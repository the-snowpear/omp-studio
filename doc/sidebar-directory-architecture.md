# 左侧对话列表架构升级技术设计文档（v1.2 最终实施定稿）

- **版本与状态**：`v1.2`（通过架构复审，完成两轮产品体验对齐、全链路源码实证审校、受控异步与 DTO 编码实验，以及两轮评审全部 P0 / P1 / P2 闭环修订，具备直接进入 Phase 0 基准与实施条件；基线为已合流 `feat/studio-responsiveness` 阶段 A–C 与 `feat/conversation-content` Phase 0–5 的 [`feat/conversation-content`](file:///D:/Project/omp-studio-wt-content) `e4d9cf27`）
- **适用范围**：OMP Studio 桌面端（Windows / macOS / Linux）、Web UI、SSH 与 WSL 远程项目的左侧「纯对话 + 项目与对话」目录列表（不改动 `WorkspaceTree` 文件树与 `omp-patch/` 上游 Runtime overlay）
- **关联基线**：
  - 上游 Runtime：`v19.5.0-studio.25`（**零 Runtime Overlay 变更，零补丁冲突**）
  - 桌面响应架构：[`doc/studio-responsiveness-architecture.md`](file:///D:/Project/omp-studio-wt-content/doc/studio-responsiveness-architecture.md)（本设计承接其阶段 D 的可重建持久化目录索引，并与独立 Host、三车道流控、`Outbox` / `turn.submit` v3、`onAuthorityReset` 完整咬合）
  - 对话内容架构：[`doc/conversation-content-architecture.md`](file:///D:/Project/omp-studio-wt-content/doc/conversation-content-architecture.md)（本设计复用其 `ConversationWorkspaceStore`、`ProjectReads`、`rendererResources.ts`、`@tanstack/react-virtual` 与滚动位置保持哲学）

> [!IMPORTANT]
> **v1.1 → v1.2 协议与稳健性最终定稿修订摘要**
> 1. **P0-1 Opt-in 下沉至逻辑事件连接 + 同游标兼容投影 + Web 订阅就绪屏障**：解决 [`transport-web/src/server.ts:98,289`](file:///D:/Project/omp-studio-wt-content/packages/transport-web/src/server.ts#L98) 多标签复用 `session.view` 与 [`remote/server.ts:120`](file:///D:/Project/omp-studio-wt-content/apps/desktop/src/remote/server.ts#L120) SSH 根连接复用 `host.composition.transport` 导致的混合版本污染。每个逻辑事件连接独立声明 `acceptHistoryChanged`；共享 `HostEventBus` 对旧连接投影同游标兼容 `state.changed`（旧端安全推进游标且零重渲染）；普通 Web 端在 [`browser-client.ts:112`](file:///D:/Project/omp-studio-wt-content/packages/transport-web/src/browser-client.ts#L112) 补齐订阅就绪屏障与就绪后版本对账。
> 2. **P0-2 有界不可变快照分页 + 工作区级修订号（根治大项目刷新饥饿）**：结合真实 DTO 编码实验（7 英文字母标题 294 B ≈ 888 条/256 KiB；120 汉字标题 647 B ≈ 404 条/256 KiB；5,000 长中文会话需 ~13 块），废除「任一 `revision` 变化即 `CURSOR_STALE` 重头拉」的策略；改为首块生成有界不可变 `snapshotId + workspaceRevision`（16 个快照 / 30s TTL），后续分块稳定续读同一快照，期间变更合流为待对账脏集并在整份快照原子提交后统一对账；`workspaceRevision` 按工作区隔离，A 项目活动绝不打断 B 项目加载。
> 3. **五项 P1 精修**：① `authorityEpoch`（[`host-composition.ts:453`](file:///D:/Project/omp-studio-wt-content/apps/desktop/src/host-composition.ts#L453) 为 FNV-1a 哈希，不单调递增）改为严格身份相等判定 + 本地单调 `connectionGeneration`；② SQLite 锁冲突（`SQLITE_BUSY`/`LOCKED`）暂退纯内存绝不删库，仅确认损坏且持有独占 `AuthorityLock` 后重建；③ 增加独立 `detailsRevision` 捕获分支数量未变但路径/首问改变的场景；④ `OutboxEntry` 增加 Host 侧稳定可选 `submittedAt` 消除多窗口/重连 `Date.now()` 漂移；⑤ 新版端严格要求 `lastTurnOutcome === "completed"`（排除 [`state-projector.ts:600`](file:///D:/Project/omp-studio-wt-content/omp-patch/overlay/packages/coding-agent/src/studio/state-projector.ts#L600) 的 `undefined` 与 `"interrupted"`），旧端单独走兼容判定；⑥ Phase 0 增补混合版本回归与 3 项 SQLite 并发/崩溃/控制面延迟压测。

---

## 1. 背景、实证根因与重构边界

### 1.1 四大体验痛点的源码与实验实证

以下根因除源码逐行核验外，均已通过受控异步实验验证复现（例如：给 B 项目新增运行项导致 A 项目已显示的页外祖先瞬间消失；相同输入仅改变异步返回顺序即导致运行会话排序反转；旧客户端收到未签约事件即触发 `cursor gap`）：

| 体验痛点 | 现有代码实证根因 |
| --- | --- |
| **闪烁与 DOM 重挂** | ① 同一对话先后经历 **3 套模型与 React `key`**：`draft:<key>`（[`AppSidebar.tsx:637`](file:///D:/Project/omp-studio-wt-content/apps/renderer/src/sidebar/AppSidebar.tsx#L637-L645)）→ `provisional:<sessionId>`（[`AppSidebar.tsx:947`](file:///D:/Project/omp-studio-wt-content/apps/renderer/src/sidebar/AppSidebar.tsx#L947)）→ `<historyId>`（[`AppSidebar.tsx:1055`](file:///D:/Project/omp-studio-wt-content/apps/renderer/src/sidebar/AppSidebar.tsx#L1055)）+ `.fork-family` 包裹切换（[`ForkTreeRow.tsx:12`](file:///D:/Project/omp-studio-wt-content/apps/renderer/src/sidebar/ForkTreeRow.tsx#L11-L18)），且 [`outbox.ts:149`](file:///D:/Project/omp-studio-wt-content/apps/renderer/src/composer/outbox.ts#L149) 在投递确认后立即移除草稿与 Outbox 条目形成交接空窗；<br/>② [`useSidebarActivity.ts:90-128`](file:///D:/Project/omp-studio-wt-content/apps/renderer/src/sidebar/useSidebarActivity.ts#L90-L128) 的全局 `missingKey` 任意变动即立刻返回 `[]`，连带清掉无关项目的页外祖先，使分叉树炸散再闪回；<br/>③ [`AppSidebar.tsx:820-875`](file:///D:/Project/omp-studio-wt-content/apps/renderer/src/sidebar/AppSidebar.tsx#L820-L875) 以 `sameTarget` 硬切完整分支与阉割版 [`TargetProjectHistory.tsx`](file:///D:/Project/omp-studio-wt-content/apps/renderer/src/sidebar/TargetProjectHistory.tsx)；<br/>④ [`AppSidebar.tsx:433-450`](file:///D:/Project/omp-studio-wt-content/apps/renderer/src/sidebar/AppSidebar.tsx#L433-L450) 渲染期写 `activePath` + 无依赖 `useLayoutEffect` 同步重提；[`useSessionTitles.ts:140`](file:///D:/Project/omp-studio-wt-content/apps/renderer/src/history/useSessionTitles.ts#L138-L143) 异常清空徽章；[`useProjectHistories.ts:153`](file:///D:/Project/omp-studio-wt-content/apps/renderer/src/sidebar/useProjectHistories.ts#L153-L155) 跨 `generation` 丢弃旧快照闪回 `loading`。 |
| **顺序错乱与无预警跳位** | ① 排序权在 4 层分裂且互斥（`session-catalog.ts` → `facade/history.ts` 先截断 → `AppSidebar.tsx:913` 重排 → `TargetProjectHistory.tsx:96` `rankOf: () => 0`）；<br/>② `waiting` 未进入高优（[`threadRunning.ts:18`](file:///D:/Project/omp-studio-wt-content/apps/renderer/src/sidebar/threadRunning.ts#L18-L20) 只认 `running`/`compacting`）；<br/>③ `history`/`provisional` 的 `updatedAt` 写死 `0`，页外项按 `Promise.all` 返回先后 `push`（[`useSidebarActivity.ts:110-116`](file:///D:/Project/omp-studio-wt-content/apps/renderer/src/sidebar/useSidebarActivity.ts#L110-L116)），同档顺序非确定；<br/>④ `recentlyEnded` 靠局部 10 分钟 `setTimeout` 抢位，整点无预警掉落，切目标即丢；<br/>⑤ 无独立滚动锚定，上方插入或重排直接顶跳视口内容；相对时间无统一时钟；「展开更多 +N」混算多源且硬限 `200` 条。 |
| **I/O、渲染与样式卡顿** | ① [`session-catalog.ts:160-188`](file:///D:/Project/omp-studio-wt-content/packages/studio-host/src/session-catalog.ts#L160-L188) 每次查询遍历全局 `sessions/` + `archive/sessions/` 并全量 `lstat` 后再滤 `allowedCwd`；[`host-composition.ts:1337`](file:///D:/Project/omp-studio-wt-content/apps/desktop/src/host-composition.ts#L1337) 为每个 scoped context 另建独立目录扫描实例；[`readSessionActivity`](file:///D:/Project/omp-studio-wt-content/packages/studio-host/src/session-catalog.ts#L744-L826) 全文流式建树常驻 `approvalCache`（满 8,192 直接 `clear()`）；<br/>② 无推送事件导致 [`AppShell.tsx:1772`](file:///D:/Project/omp-studio-wt-content/apps/renderer/src/workbench/AppShell.tsx#L1772-L1777) 每次流式在 `0/2/8s` 轰出 9 次 `history.list`，分叉多时 [`useProjectHistories.ts:164`](file:///D:/Project/omp-studio-wt-content/apps/renderer/src/sidebar/useProjectHistories.ts#L164-L171) 倍增循环重扫；<br/>③ [`runtime-session.ts:241-268`](file:///D:/Project/omp-studio-wt-content/apps/desktop/src/runtime-session.ts#L241-L268) 与 [`facade.ts:192-207`](file:///D:/Project/omp-studio-wt-content/packages/host-client-api/src/facade.ts#L192-L207) 均把每次状态发布都跳动的 `lastActivityAt` 编入去重指纹（且 `facade.ts` 漏比 `lastTurnError`/`sessionKind`），引发 `AppShell`（4,530 行）→ 未 memo 的 `AppSidebar`（1,580 行）高频整树重渲染及所有关闭菜单热构建；<br/>④ [`sidebar.css:582-679`](file:///D:/Project/omp-studio-wt-content/apps/renderer/src/styles/sidebar.css#L582-L679) 深层 `:has(~ .fork-family ...)` + `.t-meta` `max-width` 布局过渡 + 零虚拟化（各因素真实耗时占比由 Phase 0 基准采样精确拆分）。 |
| **14 源碎片化导致高脆弱** | 14 个独立状态源在 `AppShell` 与 `AppSidebar` 中靠十余个 `useEffect` 与脆弱标志位手工缝合，任何一处微调都易引发连锁回归。 |

### 1.2 架构边界：保留什么 vs. 重写什么

- **明确保留**：`AppSidebar` 外壳 Chrome（顶栏、快捷按钮、`SkillsDrawer`、`SidebarFooter`）、`WorkspaceTree` 文件树与 `SidebarFold`（`tree` 模式）、`SidebarDockCards`、Desktop 独立 Host 与三车道流控、`Outbox` + `ComposerDraftBook`、`ProjectReads` 指针预取、`omp-patch/` Runtime overlay（零改动）、现有视觉语言 / 主题 token / 预览开关隔离 / 双语体系。
- **彻底重写**：① Host 侧可重建增量目录索引与推送协议；② Renderer 侧单权威跨主机目录编排与单项目独立 Store；③ 扁平树虚拟化、独立滚动锚定、单例菜单与无重排/无 `:has()` 微交互实现。

---

## 2. 已锁定的产品体验规格（产品设计验收基线）

以下 8 项产品契约保持不变，作为全链路实现与测试迁移的唯一产品准绳：

1. **四档确定性排序（所有项目、Chat、本机与已连接远程一致）**：
   - `Tier 0 · 置顶（Pinned）` → `Tier 1 · 待处理（Waiting：审批/提问/计划/工作树与投递阻断）` → `Tier 2 · 运行中（Running：生成/压缩/活跃首发中）` → `Tier 3 · 自然活跃时间流（有内容草稿与空闲/已完成/报错对话，按活跃时间倒序，稳定 ID 兜底）`。
   - 多个置顶项之间按 `Waiting > Running > 活跃时间倒序` 排序；连续编辑同一条未发草稿期间锁定其当前编辑锚位，不与兄弟草稿互跳。
2. **「已完成」轻盈未读语义（绝不抢位、绝不误报）**：
   - 仅当**后台（非当前聚焦查看）会话正常结束一轮生成**（明确排除用户取消/中断、上下文压缩结束、API 报错与连接断开）时，行尾展示灰色「已完成」胶囊，**不改变行位置**；
   - 用户点开查看该会话、发起新消息或 10 分钟静默到期后原地淡回相对时间，**全程不移动行位**。
3. **分叉树嵌套、活跃家族上浮与历史分支防刷屏**：
   - 独立子分叉收在来源会话下（支持折叠、手动「移出分叉树」与「移回」）；会话内历史路径（`SessionPathRow`）与独立子会话视觉区分明确，非活跃会话历史路径**默认折叠**；
   - 家族在项目中的排位由已附加成员中最高档位与最新活跃时间决定；分页按顶层可见行/家族计数，展开折叠不挤走其他顶层会话。
4. **新对话单行全生命周期零闪烁演进**：
   - 空白未输入的新对话不占位；输入首个内容后出现草稿行 → 发送准备/投递/流式/落盘命名/归档全程**原地同一行平滑演进**（取消且草稿非空则原地退回草稿，空则静默移除；工作树切换项目时平滑迁入目标项目）。
5. **克制首屏 6 条 + 精确「展开更多 (+N)」+ 突破 200 上限 + 滚动位置稳固**：
   - 默认每项目展示 6 条顶层家族，点击「展开更多」每次 `+10` 且突破 200 上限；支持千级对话流畅虚拟滚动，且在上方发生插入、重排、归档时**严格保持当前视口阅读位置不跳动**。
6. **本机与已连接 SSH / WSL 体验 100% 统一**：
   - 所有已连接主机均具备实时状态、项目头计数、草稿、多窗口选中态与完整右键/`⋯` 菜单（动作强绑定目标主机与能力，绝不把远程动作误发到本机），跨主机切换窗口零退化、零闪烁。
7. **离线远程项目的温和只读缓存 + 一键续连**：
   - 本次运行期已加载过历史的远程主机断线后，柔和灰显保留最近列表并在项目顶部挂紧凑「已断开 · 重新连接」条，点击任意缓存行自动触发重连并打开；从未连过的项目展示简洁连接入口。
8. **保留三项精致微交互质感，消除布局回流与二次入场**：
   - 完整保留「悬停右缘渐隐 + 长标题滚读」「分叉树连线悬停与选中高亮」「用户主动展开项目的平滑伸缩与克制错峰」，但消除 `max-width` 挤压重排、消除 `:has(~ ...)` 广域样式失效、杜绝异步补行或滚动复用重播入场动画。

---

## 3. 总体数据所有权与分层架构（与前两轮架构有机融合）

```mermaid
flowchart TD
  subgraph HOST["Layer 1 · Host 进程内 (Desktop utilityProcess / Web 守护 / SSH 远端 Host)"]
    JSONL["JSONL 会话文件 · Pins · Cold Archive<br/>(唯一持久事实来源)"]
    CACHE["可重建持久化索引 (node:sqlite Worker)<br/>Phase 0 基准定型 · 缺失/损坏静默重建"]
    IDX["SessionCatalogIndex (单 Host 单例)<br/>统一脏文件调度队列 (fs.watch + 显式突变)<br/>固定轻量元数据 + 有界字节预算详情缓存"]
    Q1["history.directoryIndex<br/>(轻量排序元数据 + 家族边 + 字节预算分块)"]
    Q2["history.directoryDetails<br/>(按需加载分支路径与详情 + 字节预算)"]
    EV["history.changed (Opt-in 推送)<br/>(authorityEpoch + revision + 语义去重)"]
    RES["residents.changed (语义指纹去噪 + 补透传 lastTurnOutcome)"]
  end

  subgraph CLIENT["Layer 2 · Client 传输与一致性栅栏"]
    RED["reducer.ts + studio-client.ts<br/>history.changed 仅推进 cursor · 不触发 onState/AppShell"]
    TR["traffic.ts (normal 车道 · 让路 control · 隔离 bulk)"]
  end

  subgraph STORE["Layer 3 · Renderer 目录状态层 (真实 / 预览严格隔离)"]
    TC["TargetDirectoryController (每 Target 对等)<br/>authorityEpoch+revision+gen 栅栏 · SWR · 离线缓存 · 旧 Host 降级"]
    LIFE["RowIdentityRegistry + AwaitingCatalog 桥<br/>五维作用域键 · 融合 Outbox(12态) + DraftBook + Residents + Archive"]
    PS["ProjectDirectoryStore (单项目独立实例!)<br/>独占四档排序 · 家族投影 · 准确 remainingFamilies · 单行局部更新"]
    HUB["ConversationDirectoryHub (轻量编排器)<br/>共享 30s 时钟 · CompletedTracker · rendererResources 观测"]
  end

  subgraph VIEW["Layer 4 · 虚拟化与零抖动视图 (sidebar/directory/)"]
    VL["ConversationDirectory (@tanstack/react-virtual)<br/>独立滚动锚定 · 焦点/菜单/拖拽行保留 · 委托 data-wire-hot"]
    ROWS["memo(ProjectHeaderRow / ConversationThreadRow / SessionPathRow)"]
    MENU["DirectoryRowMenu (单实例按需 Portal · 强绑定 ActionTarget)"]
  end

  JSONL <--> IDX
  CACHE <--> IDX
  IDX --> Q1 & Q2 & EV
  Q1 & Q2 & EV & RES --> TR --> RED --> TC
  TC --> LIFE --> PS --> HUB --> VL --> ROWS & MENU
```

### 3.1 数据所有权黄金边界（彻底解决 P0-1 与全局 Store 瓶颈）

| 归属层 | 唯一权威职责 | 明确不越权 |
| --- | --- | --- |
| **Host (`SessionCatalogIndex`)** | 物理文件发现、安全边界（symlink/size/cwd）、可重建缓存对账、增量变更检测、**完整轻量物理目录元数据**与**按需重型详情**交付、Opt-in 版本化推送 | **不决定**最终 UI 排序、**不算**含草稿/移出分叉后的最终「展开更多 +N」、不向未 Opt-in 的旧客户端推送新事件 |
| **Renderer (`TargetDirectoryController` + `RowIdentityRegistry`)** | 跨主机连接/离线状态、`authorityEpoch + revision + requestGeneration` 栅栏、稳定 `rowKey` 别名表、**`AwaitingCatalog` 交接保活**、旧 Host 兼容降级 | 不跨项目大锅饭重算整棵树 |
| **Renderer (`ProjectDirectoryStore`，每项目独立)** | **独占单项目最终四档排序、分叉树嵌套与 `detached` 布局、`visibleFamilyLimit` 切片、准确 `remainingFamilies` 计算与扁平连线投影** | 单个项目变动绝不触碰其他项目 Store 的快照引用 |
| **Renderer (`ConversationDirectoryHub`)** | 跨 Target 与项目注册编排、共享 30s 相对时间/过期时钟、`CompletedTracker`、对接 `ConversationWorkspaceStore` 与 `rendererResources.ts` | 不把所有项目塞进单个巨型全局对象统一重建 |
| **Renderer (`ConversationDirectory` View)** | `@tanstack/react-virtual` 渲染、独立滚动锚定、焦点/菜单/拖拽行保留、委托 `data-wire-hot` 连线高亮、单实例按需菜单 | 不再接收 `AppShell` 的 `ViewState` 或 70 字段 `ShellChrome` |

### 3.2 与前两轮重构的有机融合清单

- **融合 `feat/studio-responsiveness`**：
  - `SessionCatalogIndex` 与 `node:sqlite` Worker 全部驻留独立 Host（`utilityProcess` / Web 守护进程 / SSH 远端 Host），严守 Main 零业务 spawn / 零业务磁盘遍历；
  - `history.directoryIndex` / `history.directoryDetails` 全部走 [`remote/traffic.ts`](file:///D:/Project/omp-studio-wt-content/apps/desktop/src/remote/traffic.ts) 的 `normal` 车道并受单帧字节预算（`256 KiB`）约束，永不阻塞 `control` 取消/审批，也不抢占 `bulk` 正文续读配额；
  - 直接消费 `Outbox`（[`composer/outbox.ts`](file:///D:/Project/omp-studio-wt-content/apps/renderer/src/composer/outbox.ts)）12 态与 `ComposerDraftBook`（[`composer/draftStore.ts`](file:///D:/Project/omp-studio-wt-content/apps/renderer/src/composer/draftStore.ts)），在 `ConversationCoordinator.confirm()` 后自动经 `AwaitingCatalog` 无缝交接给 Host 目录；
  - 订阅 `onAuthorityReset`（[`projectReads.ts:101`](file:///D:/Project/omp-studio-wt-content/apps/renderer/src/conversationWorkspace/projectReads.ts#L101)）实现 Host 重建/断管重连后的静默 SWR 对账。
- **融合 `feat/conversation-content`**：
  - 复用 `@tanstack/react-virtual`（`^3.14.10`）、`rendererResources.ts`（`"stores"` 观测面）、`prefetchConversationPage` 指针预取；
  - 在 [`ConversationWorkspaceStore`](file:///D:/Project/omp-studio-wt-content/apps/renderer/src/conversationWorkspace/store.ts) 中以唯一 `directory: ConversationDirectoryHub`（`real` / `demo` 严格隔离）取代原有 `histories` + `provisionals`；
  - 通过 [`PersistentWorkbenchShell.tsx`](file:///D:/Project/omp-studio-wt-content/apps/renderer/src/conversationWorkspace/PersistentWorkbenchShell.tsx) 直接向侧栏注入 `store.directory`，斩断 `AppShell` 经 `shellBridge.publish()` 透传 `ViewState` 导致的整栏重渲染。
- **零 Runtime Overlay 变更**：`omp-patch/` 全程零改动，与现有 `studio.25` 及未来上游升级零冲突。

---

## 4. Layer 1 · Host 双层索引、可重建缓存与双向兼容协议

### 4.1 拆分为两类字节预算查询 + 有界不可变快照分页（解决 P0-1 / P0-2 / P1）

保留既有 `history.list` 完整不变（服务 `HistoryPage`、`HomePage`、旧端与旧测试），在 `@omp-studio/client-contract` 新增两类受 `ClientBootstrap.historyDirectory === true` 门控的查询：

#### 查询 1：`history.directoryIndex`（轻量物理排序元数据 + 有界不可变快照分块）

真实 DTO 编码实测（基于仓库 `historyIdFor()` / `threadIdFor()`）：7 英文字符标题单条约 `294 B`（`256 KiB` 容纳 ~888 条），120 汉字标题单条约 `647 B`（`256 KiB` 容纳 ~404 条）；因此 5,000 条长中文会话需要 ~13 块续读。为彻底杜绝活跃大项目在多块读取期间因目录变更反复重启饥饿，采用 **工作区级 `workspaceRevision` + 有界不可变快照 `snapshotId`**：

```ts
export const DIRECTORY_INDEX_MAX_ENCODED_BYTES = 256 * 1024;
export const DIRECTORY_INDEX_DEFAULT_LIMIT = 800;

export interface SessionDirectoryIndexInput {
  readonly workspaceId: WorkspaceId;
  readonly status?: "active" | "archived";
  /** 续读同一不可变快照时传首块签发的 snapshotId 与 cursor；省略表示开启新快照。 */
  readonly snapshotId?: string;
  readonly cursor?: string;
  /** 单块条数软上限（默认 800，严格受 256 KiB 实际 JSON 编码字节动态截停）。 */
  readonly limit?: number;
  /** 首块顺带确保包含的特定会话（如极长工作区首块外的活跃 resident/打开窗口/草稿来源），上限 64。 */
  readonly includeSessionIds?: readonly SessionId[];
}

/** 固定轻量目录项：故意不含可变长 `branches[]` 与 `summary`（实测 ~294 B–647 B，视标题长短而定）。 */
export interface SessionDirectoryIndexEntry {
  readonly historyId: HistoryEntryId;
  readonly threadId: ThreadId;
  readonly sessionId: SessionId;
  readonly sessionKind?: SessionKind;
  readonly title?: string;              // sanitizeDisplayText <= 120 chars
  readonly status: SessionHistoryStatus;
  readonly pinned: boolean;
  readonly startedAt: string;
  readonly lastActiveAt: string;
  readonly waitingForApproval?: boolean;
  readonly lastTurnError?: boolean;
  readonly parentSessionId?: SessionId;
  readonly rootSessionId?: SessionId;
  readonly forkedFromSessionId?: SessionId;
  readonly forkPointId?: string;
  readonly originLeafId?: string;
  /** 仅告知会话内是否存在可展开的本地历史分支（> 0 时展开再走 directoryDetails）。 */
  readonly localBranchCount: number;
}

export interface SessionDirectoryIndexResult {
  readonly workspaceId: WorkspaceId;
  readonly authorityId: AuthorityId;
  readonly authorityEpoch: AuthorityEpoch;
  /** 仅在存在 nextCursor（需多块续读）时签发的有界不可变快照令牌（每 Host 上限 16 份，TTL 30s）。 */
  readonly snapshotId?: string;
  /** 工作区级单调递增修订号（A 项目活动绝不递增 B 项目的 workspaceRevision）。 */
  readonly workspaceRevision: number;
  /** 工作区级分支详情修订号（用于检测 branchCount 未变但路径/首问/activeLeafId 变更）。 */
  readonly detailsRevision: number;
  readonly entries: readonly SessionDirectoryIndexEntry[];
  /** 命中 includeSessionIds 且不在 entries 内的补充元数据（含必要祖先链）。 */
  readonly extraEntries: readonly SessionDirectoryIndexEntry[];
  /** 本工作区符合 status 的物理总会话数。 */
  readonly totalSessions: number;
  readonly nextCursor?: string;
}
```

#### 查询 2：`history.directoryDetails`（按需拉取历史路径与可变详情 + 字节预算）

```ts
export const DIRECTORY_DETAILS_MAX_ENCODED_BYTES = 256 * 1024;

export interface SessionDirectoryDetailsInput {
  readonly workspaceId: WorkspaceId;
  /** 需要拉取会话内分支路径的 sessionId 列表（上限 16；单会话超大分支支持传 branchCursor 续读）。 */
  readonly sessionIds: readonly SessionId[];
  readonly branchCursor?: string;
  readonly maxEncodedBytes?: number;
}

export interface SessionDirectoryDetailRow {
  readonly sessionId: SessionId;
  readonly branches: readonly SessionHistoryBranchSummary[];
  readonly nextBranchCursor?: string;
  readonly truncatedBranches?: boolean;
}

export interface SessionDirectoryDetailsResult {
  readonly workspaceId: WorkspaceId;
  readonly detailsRevision: number;
  readonly rows: readonly SessionDirectoryDetailRow[];
}
```

#### 有界不可变快照续读与零饥饿闭环

1. **首块建快照（零深拷贝）**：当某工作区条目数超过单帧 `256 KiB` 字节预算时，`SessionCatalogIndex` 对该工作区当前已排序的不可变条目数组保存只读引用快照（`snapshotId`、`workspaceRevision`、`entries[]`、`expiresAt = now + 30_000`），登记在每 Host 上限 `16` 份的 LRU 快照表中；若单块即返回全部条目，则不分配快照。
2. **续块稳定读取**：后续请求携带 `{ workspaceId, snapshotId, cursor }`，从同一份不可变快照按字节预算切片读取，**绝不因读取期间同项目有新消息写入而触发 `CURSOR_STALE` 重头开始**；读完末块或连接关闭时立即释放该快照。
3. **读取期间变更的原子合流**：前端在多块读取期间收到的 `history.changed`（若命中该 `workspaceId` 且 `workspaceRevision > snapshot.workspaceRevision`）被合流记入该项目的 `pendingReconcile`（合并受影响的 `sessionIds` 或标全量轻对账）；待末块抵达、整份不可变快照**原子提交**后，再统一拉取变更差量（或补齐变动项），彻底杜绝半成品闪烁与刷新饥饿。
4. **仅真失效才回退重试**：只有 `snapshotId` 过期（> 30s）/ 被极限并发淘汰 / Host 换代时才返回 `CURSOR_STALE`，前端最多重试 2 次并保留旧展示内容防闪白。

### 4.2 推送一致性与双向版本兼容机制（彻底闭环 P0-1 / P0-3 / P1）

#### 1. 一致性五条铁律（身份相等 + 本地连接代次 + 工作区级修订号）

1. **`authorityId + authorityEpoch` 严格按身份相等判定（修复 P1）**：[`host-composition.ts:453`](file:///D:/Project/omp-studio-wt-content/apps/desktop/src/host-composition.ts#L453) 的 `authorityEpochFromOpaque()` 通过 FNV-1a 哈希生成，**跨代不保证单调递增**。因此全链路禁止用 `<` / `>` 比较 `authorityEpoch`，统一使用 **`(authorityId, authorityEpoch, connectionGeneration)`** 三元组做身份相等校验——`connectionGeneration` 由前端 `TargetDirectoryController` 本地单调自增（每次 `onAuthorityReset`、断线重连或目标状态 `generation` 变更即 `+1`）。
2. **工作区级 `workspaceRevision` + `detailsRevision` 隔离**：`history.changed` 事件载荷携带精确工作区范围与双修订号：
   ```ts
   export interface HistoryCatalogChange {
     /** 全局兜底修订号（仅当 workspaceId 省略、如全局 pin 文件重建时生效）。 */
     readonly globalRevision: number;
     /** 受影响的精确工作区；省略表示跨工作区全局变更。 */
     readonly workspaceId?: WorkspaceId;
     /** 该工作区的轻量目录修订号（单调递增，按 authority 作用域隔离）。 */
     readonly workspaceRevision?: number;
     /** 该工作区的分支详情修订号（路径切换或分支内容变动但数量不变时亦递增）。 */
     readonly detailsRevision?: number;
     /** 受影响的会话 ID 提示（上限 32 个；超出时省略并由前端按工作区对账）。 */
     readonly sessionIds?: readonly SessionId[];
     readonly reason: "created" | "updated" | "title" | "archived" | "unarchived" | "deleted" | "pinned" | "moved" | "branches" | "external";
   }
   ```
3. **Web 订阅就绪屏障 + 就绪后对账（修复 P0-1 异步 WS 竞态）**：
   - 现行 [`packages/transport-web/src/browser-client.ts:112-136`](file:///D:/Project/omp-studio-wt-content/packages/transport-web/src/browser-client.ts#L112-L136) 中仅移动端等待 `mobile.ready`，普通 Web 端的 WebSocket 订阅是异步建立的；
   - 升级普通 Web 端 WS 握手：客户端建连发送 `{ scope, historyEvents: true }` 后，新版 Web 服务端立即回发轻量控制帧 `{ kind: "events.ready" }`（对不识别该字段的旧服务端，收到首条任意帧或超 150ms 自动放行不阻塞）；
   - 同时 `TargetDirectoryController` 监听传输层 `onEventsReady` / 重连就绪信号：若首次 `history.directoryIndex` 早于 WS 真正就绪，就绪瞬间自动执行一次轻量对账检查（确保 HTTP 首查与 WS 挂接空窗内零漏事件）。
4. **乱序丢弃与并发隔离**：每 `ProjectDirectoryStore` 持有独立 `{ authorityId, authorityEpoch, connectionGeneration, appliedWorkspaceRevision, appliedDetailsRevision, requestGeneration }`，凡身份不等、请求代次过期或修订号不高于已应用值的响应与事件一律丢弃。
5. **跨重连静默 SWR**：`onAuthorityReset` 或重连后重置 `appliedWorkspaceRevision = 0`、`appliedDetailsRevision = 0`、`connectionGeneration++`，保留已渲染行不闪白并在后台拉取最新快照原子合并。

#### 2. 逻辑连接级 Opt-in + 同游标兼容投影（彻底杜绝共享 Facade 混合版本 `cursor gap`！）

现行源码存在两处多客户端复用同一 Facade / `HostEventBus` 的真实路径：
- [`packages/transport-web/src/server.ts:98,289`](file:///D:/Project/omp-studio-wt-content/packages/transport-web/src/server.ts#L98)：同一 Web Session 缓存 `session.view`，允许多个浏览器标签（可能是新旧混合版本）同时接入事件流；
- [`apps/desktop/src/remote/server.ts:120`](file:///D:/Project/omp-studio-wt-content/apps/desktop/src/remote/server.ts#L120)：SSH 根连接复用 `host.composition.transport`，新版桌面客户端断开后，旧版桌面客户端可连接仍存活的同一远端 Host。

因此 **Opt-in 所有权必须下沉到每一个逻辑事件连接（Subscriber）而非 Facade 单例**：

```mermaid
flowchart LR
  CAT["SessionCatalogIndex.onChanged"] --> FAC["StudioHostClientFacade<br/>(仅当 historySubscriberCount > 0 时才发射)"]
  FAC --> BUS["HostEventBus.emit(history.changed, cursor=41)"]
  BUS -->|"连接 A: acceptHistoryChanged === true<br/>(新版标签 / 新版 SSH / Desktop)"| A["投递完整 history.changed (cursor=41)"]
  BUS -->|"连接 B: acceptHistoryChanged === false<br/>(旧版标签 / 旧版 SSH)"| B["投递同游标兼容投影 state.changed (cursor=41)<br/>旧 reducer 安全推进游标 · 0重渲染 · 0 cursor gap"]
```

- **逐传输层逻辑连接 Opt-in 落点**：
  1. **`HostEventBus`（[`packages/host-client-api/src/events.ts`](file:///D:/Project/omp-studio-wt-content/packages/host-client-api/src/events.ts)）**：`subscribe(scope, listener, options?: { readonly acceptHistoryChanged?: boolean })` 默认 `false`；维护 `historySubscriberCount`（引用计数归零时跳过发射）；发射 `history.changed` 时，对 `acceptHistoryChanged === true` 的订阅者投递原事件，对 `false` 的订阅者原地投影为同 `cursor`、同 `authorityEpoch`、同 `stateVersion`、同 `occurredAt` 的 `{ kind: "state.changed" }`——旧版 [`reducer.ts:908-914`](file:///D:/Project/omp-studio-wt-content/packages/client/src/reducer.ts#L908-L914) 仅推进游标不改 `entities`，旧版 [`shellMemory.ts:25`](file:///D:/Project/omp-studio-wt-content/apps/renderer/src/shellMemory.ts#L25) 将其排除出事件日志，**真正做到旧端零断档、零重渲染、零噪声**！
  2. **Web WS（[`packages/transport-web/src/browser-client.ts`](file:///D:/Project/omp-studio-wt-content/packages/transport-web/src/browser-client.ts) + [`server.ts`](file:///D:/Project/omp-studio-wt-content/packages/transport-web/src/server.ts) + [`apps/desktop/src/web/server.ts`](file:///D:/Project/omp-studio-wt-content/apps/desktop/src/web/server.ts)）**：新版 `BrowserClient` 在 WS 首帧发送 `{ scope, historyEvents: true }`；服务端按单条 WebSocket 连接绑定 `acceptHistoryChanged: Boolean(frame.historyEvents)`；旧标签未发送该字段即为 `false`。
  3. **SSH / Remote（[`apps/desktop/src/remote/server.ts`](file:///D:/Project/omp-studio-wt-content/apps/desktop/src/remote/server.ts) + [`remote/transport.ts`](file:///D:/Project/omp-studio-wt-content/apps/desktop/src/remote/transport.ts)）**：新版远端客户端在 `subscribe`（或 `hello`）中声明 `historyEvents: true`；`remote/server.ts` 按当前 `peer` 连接绑定该标志，连接断开自动释放，后接进来的旧 SSH 客户端天然为 `false`。
  4. **Desktop IPC（[`apps/desktop/src/ipc.ts`](file:///D:/Project/omp-studio-wt-content/apps/desktop/src/ipc.ts) + [`ipc-validation.ts`](file:///D:/Project/omp-studio-wt-content/apps/desktop/src/ipc-validation.ts)）**：同版本打包的桌面 preload 在内部注册载荷传可选 `historyEvents: true`（校验白名单显式放行）。
  5. **未来防御**：同步加固新版 [`reducer.ts:990`](file:///D:/Project/omp-studio-wt-content/packages/client/src/reducer.ts#L990) 的 `default:` 分支安全推进 `cursor`，防止未来新增权威事件再出现游标停滞。

#### 3. 全局事件链零噪声补齐

- [`packages/host-client-api/src/events.ts:59`](file:///D:/Project/omp-studio-wt-content/packages/host-client-api/src/events.ts#L59)：`HostEventSeed` 增加 `{ readonly kind: "history.changed"; readonly change: HistoryCatalogChange }`（`runtimeEpoch: null`）。
- [`packages/client/src/studio-client.ts:293-302`](file:///D:/Project/omp-studio-wt-content/packages/client/src/studio-client.ts#L293-L302)：`streamProgressOnly` 纳入 `action.event.kind === "history.changed"`，目录推送只投递 `client.subscribe` 监听者，绝不唤醒 `stateListeners` / `App.tsx` / `AppShell.tsx`。

### 4.3 `SessionCatalogIndex`：可重建 `node:sqlite` 缓存、分级锁故障策略与统一脏队列（解决 P0-4 & P1）

#### 1. 选型路线与严格的锁/损坏分离策略（对齐 `studio-responsiveness` 阶段 D）

- 借鉴 [`packages/host-client-api/src/usage-db.ts:20-80`](file:///D:/Project/omp-studio-wt-content/packages/host-client-api/src/usage-db.ts#L20-L80) 的 Node 24 内置 `node:sqlite`（`DatabaseSync`）+ 独立轻 Worker 模式（零原生依赖），但正视**本场景涉及增量写入、WAL 事务、版本迁移与异常恢复，复杂度高于只读的 `usage-db.ts`**，因此在 Phase 0 做专项并发与崩溃压测后再决定是否默认启用。
- **可重建缓存契约（JSONL 永远是唯一真相源）**：
  - 缓存文件落于应用缓存目录（`session-catalog-v1-<agentDirHash>.sqlite`，WAL 模式，由持有 Host 独占 `AuthorityLock` 的写入者访问）；
  - 拆表存储：`sessions_meta`（固定轻量元数据列，启动快速加载）+ `sessions_details`（可变长 `branches_json` 与 `details_hash`，仅 `history.directoryDetails` 按需查出）；
  - 启动流：**① 加载上次确认的轻量元数据**（含准确 `lastActivityAt`、`waitingForApproval`、`lastTurnError`、`localBranchCount`，消除「先按 `mtime` 排再后台跳序」）→ **② `readdir + lstat` 差量核对 `(mtimeMs, ctimeMs, size, ino)`**，未变文件 0 打开，仅增量扫描变动文件并写回缓存。
- **严禁在锁冲突时删库重建（修复 P1 高风险策略）**：
  - **`SQLITE_BUSY` / `SQLITE_LOCKED` / 临时文件占用**：**绝不删除数据库文件**！记录诊断告警并平滑退回本次运行的纯内存模式（下一次空闲周期可按退避策略重试打开）；
  - **`SQLITE_CORRUPT` / `SQLITE_NOTADB` / `PRAGMA quick_check` 失败 / schema 版本不匹配**：**仅在确认当前 Host 持有独占 `AuthorityLock` 且已关闭全部 Worker 连接句柄后**，才原子移除/替换损坏库及 `-wal`/`-shm` 文件并从 JSONL 全量重建；
  - 旧版 Node 远端缺少 `node:sqlite` 时，静默降级纯内存模式零报错。

#### 2. 实际字节预算边界（移除固定单条大小与单帧覆盖率假设）

- **常驻轻量元数据索引**：仅保存固定标量结构（截断 `title <= 120` 字符，不含 `branches[]` 与 `summary`）；按实测 UTF-8 编码体积在 **294 B（短英文）~ 647 B（120 汉字）** 之间浮动，内存占用按实际估算字节可观测上报（Phase 0 实测 5,000 条真实语料峰值）。
- **可变长详情缓存（`branches[]`）**：独立按 **实际估算字节预算 `<= 8 MiB`**（LRU 淘汰），淘汰后从 SQLite 详情表或 JSONL 透明回读。
- **增量扫描节点树（`ApprovalNode` Map）**：独立按 **实际估算字节预算 `<= 16 MiB` 且最多 128 个活跃会话**（LRU 淘汰），覆盖持续写入中的活跃会话。

#### 3. 统一脏文件调度队列 + 独立 `detailsRevision` 指纹（解决 P1 漏刷分支详情）

```mermaid
flowchart LR
  FW["浅层 fs.watch<br/>(sessionsRoot + 二级子目录 + archiveRoot + pins)"] --> Q
  EX["显式 Host 突变 notifyMutated()<br/>(archive/delete/create/fork/move/rename/pin/confirm/tree.navigate)"] --> Q
  RC["低频安全对账 (目录超 watch 上限时)"] --> Q
  Q["唯一去重脏队列<br/>dirtyFiles: Set + dirtyDirs: Set + dirtyPins: boolean<br/>50ms 防抖合并 · 串行 flush"]
  Q --> SCAN["增量单文件读取<br/>(保留 136206ab ctime+hasTitleSlot & ino 守卫)"]
  SCAN --> DIFF["双指纹语义比对<br/>1) metaHash (公开轻量索引字段)<br/>2) detailsHash (branches 列表 + activeLeafId + firstPrompt + lastActiveAt)"]
  DIFF -->|"metaHash 或 detailsHash 任一变化"| EMIT["按需递增 workspaceRevision / detailsRevision<br/>写回缓存 · 合并派发 history.changed"]
  DIFF -->|"两者均无变化"| NOOP["静默吸收 (不涨 revision · 不推事件)"]
```

- 即便用户在会话内执行分支切换（`session.tree.navigate`）或修改某分支首问导致 `localBranchCount` 数值未变，只要 `detailsHash` 变化，Host 就会递增 `detailsRevision` 并推送 `history.changed { reason: "branches", detailsRevision, sessionIds }`，前端已展开的 `SessionPathRow` 立即精准更新。

### 4.4 修正 `emitResidents` / `residentsEqual` 与透传 `lastTurnOutcome`

1. [`packages/client-contract/src/read-models.ts:287-299`](file:///D:/Project/omp-studio-wt-content/packages/client-contract/src/read-models.ts#L287-L299)：`ResidentSessionRow` 增加可选 `readonly lastTurnOutcome?: "completed" | "interrupted";`。
2. [`apps/desktop/src/runtime-session.ts:209-283`](file:///D:/Project/omp-studio-wt-content/apps/desktop/src/runtime-session.ts#L209-L283)：
   - `residentRow` 从 `snapshot?.lastTurnOutcome` 透传 `lastTurnOutcome`；
   - `lastResidentsFingerprint` 移除高频跳动的 `lastActivityAt`，纳入 `sessionId / workspaceId / sessionKind / phase / waitKind / pendingMessages / lastTurnError / lastTurnOutcome / title / titleSource / activeSessionId`；
   - 标题或会话身份变化时顺带调用 `catalogIndex.notifyMutated()`。
3. [`packages/host-client-api/src/facade.ts:192-207`](file:///D:/Project/omp-studio-wt-content/packages/host-client-api/src/facade.ts#L192-L207)：同步修正 `residentsEqual`（去掉 `lastActivityAt`，补齐 `lastTurnError`、`lastTurnOutcome`、`sessionKind`）。

---

## 5. Layer 2 · 作用域化行身份、`AwaitingCatalog`、单项目 Store 与精准状态机

### 5.1 五维作用域身份体系与 `AwaitingCatalog` 闭环（彻底解决 P0-2 & P2）

严格遵守 [`session-catalog.ts:256`](file:///D:/Project/omp-studio-wt-content/packages/studio-host/src/session-catalog.ts#L256)「复制工作区可复用相同 Session ID」的现实约束，统一五类身份键格式（全文统一，无命名分歧）：

| 身份类型 | 规范键结构 | 说明 |
| --- | --- | --- |
| **持久会话键 `SessionScopeKey`** | `s:${targetKey}\0${workspaceId}\0${sessionId}` | 绑定 `(targetId, workspaceId, sessionId)`，跨工作区同 ID 零冲突 |
| **草稿键 `DraftScopeKey`** | `d:${targetKey}\0${draftId}` | 未发送草稿唯一键 |
| **投递键 `SubmissionScopeKey`** | `sub:${targetKey}\0${clientSubmissionId}` | 关联 `Outbox` 与 `turn.submit` v3 |
| **历史路径键 `PathScopeKey`** | `p:${sessionScopeKey}\0${leafId}` | 会话内分支路径唯一键 |
| **React 稳定行键 `RowKey`** | `row:d:${draftKey}` 或 `row:s:${sessionScopeKey}` | 首次诞生即固定，直至该行永久退出当前工作区 |

完整单行生命周期状态机（补齐 `AwaitingCatalog` 填平 [`outbox.ts:149`](file:///D:/Project/omp-studio-wt-content/apps/renderer/src/composer/outbox.ts#L149) 空窗）：

```mermaid
stateDiagram-v2
  [*] --> Draft: 输入首个字符/图片\n分配 rowKey = "row:d:<draftKey>"
  Draft --> Submitting: Outbox 受理 (queued/preparing/worktree/launch/dispatching)\n绑定 submissionKey → 同一 rowKey
  Submitting --> Bound: Outbox / Coordinator 返回 sessionId\n绑定 sessionScopeKey → 同一 rowKey (若切换工作树则迁移至目标项目)
  Submitting --> Draft: 取消且草稿非空 (或未送达退回草稿)\n原地回退 · 零重建
  Submitting --> [*]: 取消且草稿为空
  Bound --> AwaitingCatalog: Outbox 达 "submitted" 并从自身移除\nDirectoryStore 接管保留快照 (保留标题/时间/来源, 30s 安全兜底)
  Submitting --> AwaitingCatalog: 极速确认直达 "submitted"
  AwaitingCatalog --> Persisted: history.changed / directoryIndex 命中 sessionScopeKey\n无缝合入权威目录项 · 清理 AwaitingCatalog 快照 · rowKey 不变
  AwaitingCatalog --> [*]: 期间被归档/删除 (写入 tombstone) 或 30s 核对确认不存在
  Draft --> [*]: 丢弃草稿
  Persisted --> Archiving: SessionArchiveCoordinator 开始归档 (沿用同一 rowKey)
  Archiving --> [*]: 归档完成 + 写 tombstone 防迟到复活
  Archiving --> Persisted: 归档失败或点击撤销
```

- **别名回收与内存上限**：每个 `TargetDirectoryController` 的 `RowIdentityRegistry` 上限 `16,384` 条；当某行彻底离开活跃态（删除、归档完成并经最新 `revision` 确认、草稿丢弃、或 LRU 溢出且当前不在任何可见/活跃集合中）时回收其别名与 `AwaitingCatalog` 快照；归档/删除写入带 `targetRevision` 的短期 `tombstone`，在目录修订号推进超过该写入前屏蔽任何迟到旧响应，彻底防复活。

### 5.2 完整 `OutboxEntry` 12 态映射与时间来源（解决 P1）

针对 [`packages/client-contract/src/operations.ts:702-715`](file:///D:/Project/omp-studio-wt-content/packages/client-contract/src/operations.ts#L702-L715) 全部 12 种 `phase` 及无时间戳字段的事实，建立穷尽映射表：

| `OutboxEntry.phase` / `launch.state.phase` | 目录行呈现状态 | 归属排序档位 |
| --- | --- | --- |
| `"approval"` / `"paused"` / `"worktree"` 或 `launch.state.phase === "warning"` | `wait = "approval"`（阻断胶囊，悬停保留） | **Tier 1 · 待处理**（置顶项归 Tier 0） |
| `"queued"` / `"preparing"` / `"launch"` / `"dispatching"` | `running = true`（左列转圈） | **Tier 2 · 运行中**（置顶项归 Tier 0） |
| `"failed"` / `"unknown"` 或 `launch.state.phase === "failed"` | `errored = true`（左列错误标记） | **Tier 3 · 自然时间流**（置顶项归 Tier 0） |
| `"submitted"` | 立即转入 `AwaitingCatalog`（保留运行态或交由 `resident` 接管） | 跟随当前 `resident` / 置顶状态 |
| `"cancelled"` / `"removed"` | 不再以 Outbox 驱动；若 `DraftBook` 仍有内容退回 `Draft`，否则移除 | 若退回 `Draft` 则归 Tier 3 |

- **提交时间来源（Host 侧权威 `submittedAt`，修复 P1 多窗口/重连排序漂移）**：
  - 在 [`packages/client-contract/src/operations.ts:702`](file:///D:/Project/omp-studio-wt-content/packages/client-contract/src/operations.ts#L702) 的 `OutboxEntry` 上增加可选字段 **`readonly submittedAt?: string;`**，由 Host [`ConversationCoordinator.admit()`](file:///D:/Project/omp-studio-wt-content/apps/desktop/src/conversation-coordinator.ts) 首次受理时一次落盘固定（并随 `delivery-journal.ts` 持久化，跨窗口、跨重连完全一致）；
  - 前端排序时间戳严格按优先级取：`Date.parse(entry.submittedAt)` → `ComposerDraftRecord.updatedAt`（兼容旧 Host 与本地未发恢复项）→ 仅当两者均缺失时才退回本地首次观察时间。
  - **编辑期草稿锚点锁定**：每条草稿在首次进入侧栏时写入 `draftAnchorTimestamps.set(draftKey, draft.updatedAt)`；用户持续编辑同一条草稿时保持该锚点不动（不让草稿互相跳位），直到点击发送（刷新为 `submittedAt`）或清空重建。

### 5.3 精准「已完成」判定（严格区分 `completed` vs `undefined`/`interrupted`，修复 P1）

[`omp-patch/overlay/.../state-projector.ts:600-614`](file:///D:/Project/omp-studio-wt-content/omp-patch/overlay/packages/coding-agent/src/studio/state-projector.ts#L600-L614) 的 `#lastTurnTail()` 在分支尾部不是助手消息时会返回 `undefined`。因此 `CompletedTracker` 区分新旧端能力，仅在同时满足以下 **6 项条件** 时将 `(targetId, workspaceId, sessionId)` 记入未读完成态：
1. 该目标处于稳定已连接态（过滤刚建立连接的首份 `residents` 快照，以及断线重连/`connectionGeneration` 切换导致的瞬态变更）；
2. 该会话的前一阶段严格为 **`previousPhase === "running"`**（**明确排除 `"compacting"`**——上下文压缩完成不是模型答复完成）；
3. 当前阶段转为 **`nextPhase === "idle"`**；
4. **精准结局判定**：
   - **新版 Host + 现代 Runtime（`bootstrap.historyDirectory === true` 且 Runtime 支持 `lastTurnOutcome`）**：**严格要求 `row.lastTurnOutcome === "completed"` 且 `row.lastTurnError !== true`**（彻底排除 `"interrupted"` 与 `undefined` 未知状态误报）；
   - **旧版 Host / 旧版 Runtime 兼容降级**：仅当确认对端不提供 `lastTurnOutcome` 时，才退化为 `row.lastTurnError !== true`；
5. 该会话当前不是处于前台聚焦的可见会话窗口（`!isFocusedSession(targetId, sessionId)`）；
6. 一旦用户聚焦查看该会话、该会话再次进入非 `idle` 或报错/归档、或 10 分钟自然到期（由 Hub 30s 共享时钟顺带清理），立即原地清除标记，**全程零排位变动**。

### 5.4 单项目粒度 Store 隔离（采纳评审第三节核心架构优化）

避免把所有项目塞进一个全局 Store 每次全量重建 `FlatDirectoryItem[]`：

- **`ProjectDirectoryStore`**（每个 `(targetId, workspaceId)` 一个独立实例）：
  - 只订阅与本项目相关的切片：本项目的目录元数据桶、本项目的 `residents` 子集、本项目的 `outbox`/`drafts`/`AwaitingCatalog` 子集、本项目的 `ForkTreeMemory` 切片与 `expanded/visibleFamilyLimit`；
  - 产出不可变快照 `ProjectDirectoryProjection`：`{ headerRow, offlineBannerRow?, bodyRows: readonly FlatDirectoryItem[], loadMoreRow?, statusRow?, runningCount, waitingCount, remainingFamilies, activeWireKeys, version }`；
  - **单行变更优化**：一条会话标题或相对时间变化时，仅更新该项目内对应的 `UnifiedConversationRow` 对象引用；其他 14 个项目的 `ProjectDirectoryStore` **完全不重算、不通知订阅者**；
  - `ConversationDirectoryHub` 仅维护有序项目键列表并拼接各 `ProjectDirectoryStore` 的只读快照引用，构成极低成本的扁平视图列表。

### 5.5 跨主机动作强上下文绑定（解决 P1 误操作风险）

所有由侧栏发出的动作统一经强类型 **`DirectoryActionTarget`** 派发，彻底杜绝依赖「当前全局选中 `client` / `workspaceId`」的隐式假设：

```ts
export interface DirectoryActionTarget {
  readonly targetId: string | null;       // null = 本机，否则为具体 SSH/WSL profileId
  readonly workspaceId: WorkspaceId;
  readonly workspaceName: string;
  readonly rowKey: string;
  readonly sessionId?: SessionId;
  readonly threadId?: ThreadId;
  readonly historyId?: HistoryEntryId;
  readonly draftId?: string;
  readonly sessionKind?: SessionKind;
  readonly archived?: boolean;
}
```

- 每个动作处理器（打开、重命名、Pin、Fork、Handoff、Compact、Export、Archive、Delete、移出分叉、新建对话）**显式通过 `readyClient(target.targetId)` 与 `withScopedWorkspace(client, target.workspaceId)` 执行**；
- 菜单可用性严格按 `target.targetId` 对应目标的连接态与能力清单判定：例如「在系统文件管理器中打开」「在本地外部编辑器打开」仅对本机 `targetId === null` 启用，远程项目诚实禁用并附清晰原因；而 `rename / pin / fork / archive / delete / newChat` 在本机与已连接远程主机上完全对等可用；
- 离线缓存态（`offline-cached`）点击对话行时，执行 `connect(target.targetId)` → 等待目标就绪 → 校验用户未切走（`navigationGate`）→ 打开目标对话，并在行上展示局部连接反馈。

---

## 6. Layer 3 · 虚拟化、独立滚动锚定、焦点保留与无重排微交互

### 6.1 扁平树虚拟化 + 独立滚动锚定（解决 P1 视口跳动）

新建 `apps/renderer/src/sidebar/directory/scrollAnchor.ts`，借鉴对话正文区 `useConversationScroll.ts` 的稳定阅读位置机制：

1. **锚定采集**：在 `ConversationDirectory` 监听每次项目快照变化前（`getSnapshotBeforeUpdate` 等价策略或订阅变更前同步读取 `#projectList.scrollTop`），记录当前视口最顶部的可见虚拟行 `{ anchorKey: string, offsetWithinRow: number }`（忽略刚被折叠收起的项目内部行，自动回退锚定到该项目头 `project-head`）。
2. **布局后补偿**：在 `useLayoutEffect` 中，当且仅当：① 用户当前未在主动滚动/拖拽；② 非刻意触发的 `scrollIntoView`（如 `data-fork-arrive` 落点定位）；③ 列表上方发生了高度变化（例如上方项目展开、上方插入新草稿/运行项、上方条目归档移除、或排序变动）——重新查出 `anchorKey` 在新虚拟列表中的 `start`，将 `scrollTop` 精准补偿为 `newStart + offsetWithinRow`！
3. **效果保证**：用户在下方浏览某个项目的第 30 条对话时，上方另一个项目突然有会话进入「待审批」或归档移除，**用户眼前的列表纹丝不动、零跳动**。

### 6.2 虚拟列表交互保留机制（解决 P1 焦点/菜单/拖拽丢失）

通过 `@tanstack/react-virtual` 的 `rangeExtractor` 显式钉住（始终保持挂载，不被滚出视口卸载）以下 4 类瞬态交互行：
1. 当前持有键盘焦点的行（`focusedRowKey`，通过 `onFocusCapture` / `onBlurCapture` 维护）；
2. 当前打开了 `⋯` 或右键菜单的行（`openMenu?.rowKey`）；
3. 当前正在执行指针拖出开窗的行（`draggingRowKey`）；
4. 当前正在播放归档退场淡出动画的行（`leavingRowKeys`）。

### 6.3 三项微交互的无抖动重实现与动效门禁合规

1. **悬停操作 + 长标题滚读**：保留 `.t-title` 的 `container-type: inline-size`、`mask-image` 渐隐与 `.t-scroll` `translateX` 滚读；移除 `.t-meta` / `.t-wait` 的 `max-width` / `margin-left` 布局回流动画，改为右侧固定叠层槽纯 `opacity` + `transform` 交叉显隐（阻断等待态 `data-trailing-hover="keep"` 保持胶囊占位不覆盖）。
2. **分叉连线高亮**：每条扁平行直接渲染 `wireColumns` + `hasStemDown` 连线节点（带 `data-wire-key`）；选中态由投影器直接标 `data-wire-active=""`；悬停态由 `#projectList` 上唯一委托的 `onPointerOver` / `onPointerLeave` 切换可见 DOM（仅几十个节点）的 `data-wire-hot`——**0 次 React 重渲染，0 条 `:has(~ ...)` 兄弟选择器**。
3. **项目展开错峰动效**：仅在用户显式点击项目头展开时生成一次性 `expandBatch`（覆及前 10 条可见行，使用 `--dur-slower` / `--ease-nav` / `--dur-tactile`，`motionReduced()` 下直接跳过），350ms 稳定后清除，**彻底杜绝异步数据补齐或虚拟滚入时二次重播入场动画**。

---

## 7. 详细文件级增删改清单

> 所有路径以 [`D:\Project\omp-studio-wt-content`](file:///D:/Project/omp-studio-wt-content) 为基准。**零改动 `omp-patch/`**。

### 7.1 新增文件（ADD）

| 包 / 模块 | 文件路径 | 核心职责与导出 |
| --- | --- | --- |
| `studio-host` | `packages/studio-host/src/session-catalog-cache.ts` | 可重建 `node:sqlite` 持久化目录缓存（常驻轻 Worker，复用 `usage-db.ts` 模式，拆分为轻量元数据表 + 按需详情表；损坏/缺失/旧 Node 自动静默降级纯内存）。 |
| `studio-host` | `packages/studio-host/src/session-catalog-index.ts` | **`SessionCatalogIndex`**：单 Host 单例，统一脏文件去重调度队列（`fs.watch` + `notifyMutated` + 低频对账）、语义指纹去重、固定轻量索引 + `8 MiB` 详情 LRU + `16 MiB / 128 项` 活跃节点树 LRU、字节预算分块 `queryDirectoryIndex` 与 `queryDirectoryDetails`、保留 `136206ab` `ctime+hasTitleSlot` 与 `ino` 守卫。 |
| `studio-host` | `packages/studio-host/test/session-catalog-index.test.ts` | 覆盖 `node:sqlite` 缓存冷/暖启、损坏自动重建、字节预算分块与 `CURSOR_STALE`、`ctime` 首标题槽、`ino` rewind、统一脏队列去重与 `dispose`。 |
| `renderer` | `apps/renderer/src/sidebar/directory/types.ts` | 五维作用域键类型、`UnifiedConversationRow`、`FlatDirectoryItem`、`WireColumn`、`DirectoryActionTarget`、`DirectoryActionHandlers`。 |
| `renderer` | `apps/renderer/src/sidebar/directory/identity.ts` | **`RowIdentityRegistry`** + **`AwaitingCatalogStore`**：五维作用域键别名映射（有界清理）、`row:d:` / `row:s:` 统一命名、`AwaitingCatalog` 交接保留与 `revision` 级 `tombstone` 防复活。 |
| `renderer` | `apps/renderer/src/sidebar/directory/sorting.ts` | 四档确定性比较器、`OutboxEntry` 12 态映射、编辑期草稿锚点锁定、家族有效优先级计算。 |
| `renderer` | `apps/renderer/src/sidebar/directory/completedTracker.ts` | **`CompletedTracker`**：精准校验 `running → idle` + `!lastTurnError` + `lastTurnOutcome !== "interrupted"` + 非聚焦窗口，点开即清 / 10 分钟静默清除、不改排位。 |
| `renderer` | `apps/renderer/src/sidebar/directory/treeProjection.ts` | 纯函数扁平树投影器（合并轻量索引、按需详情、草稿、Outbox、AwaitingCatalog、Resident、Archive、ForkTreeMemory，产出 `FlatDirectoryItem[]`、`activeWireKeys` 与精确 `remainingFamilies`）。 |
| `renderer` | `apps/renderer/src/sidebar/directory/projectStore.ts` | **`ProjectDirectoryStore`**：单项目独立计算与发布单元，保证单会话更新仅触达单项目/单行，彻底消除全局重算瓶颈。 |
| `renderer` | `apps/renderer/src/sidebar/directory/targetController.ts` | **`TargetDirectoryController`**：单目标生命周期控制器，`authorityEpoch + revision + requestGeneration` 栅栏、Opt-in 推送订阅、`history.directoryIndex` + `history.directoryDetails`（含旧 Host `history.list` 降级）、SWR 防清零与 `offline-cached` 断线保留。 |
| `renderer` | `apps/renderer/src/sidebar/directory/directoryHub.ts` | **`ConversationDirectoryHub`**：轻量多目标编排器、共享 30s 时钟、`CompletedTracker`、对接 `rendererResources.ts`（`"stores"`）与 `PreviewDirectorySource`。 |
| `renderer` | `apps/renderer/src/sidebar/directory/scrollAnchor.ts` | 侧栏独立滚动锚定工具（`anchorRowKey + offsetPx` 采集与布局补偿，保护阅读位置不随上方变更跳动）。 |
| `renderer` | `apps/renderer/src/sidebar/directory/ConversationDirectory.tsx` | 虚拟化目录主视图（`@tanstack/react-virtual` + `rangeExtractor` 焦点/菜单/拖拽/离开行保留 + `scrollAnchor` + 委托 `data-wire-hot` + 显式展开一次性 `expandBatch`）。 |
| `renderer` | `apps/renderer/src/sidebar/directory/ProjectHeaderRow.tsx` | `memo` 项目/Chat 头组件（跨主机统一徽章、运行/等待计数、离线灰显标识与操作按钮）。 |
| `renderer` | `apps/renderer/src/sidebar/directory/ConversationThreadRow.tsx` | `memo` 对话行组件（全生命周期单行演进、pointerdown 预取、拖拽开窗、强绑定 `DirectoryActionTarget`）。 |
| `renderer` | `apps/renderer/src/sidebar/directory/OfflineBannerRow.tsx` | 离线缓存顶部紧凑重连条与未连过项目的连接入口。 |
| `renderer` | `apps/renderer/src/sidebar/directory/DirectoryRowMenu.tsx` | 单实例按需 Portal 菜单（按目标主机与能力矩阵动态构建项目/会话/草稿/路径菜单）。 |
| `renderer` | `apps/renderer/src/sidebar/directory/directory.css` | 扁平连线样式（`data-wire-hot`/`data-wire-active`）、零回流悬停叠层、离线灰显与合规模动效。 |
| `renderer` | `apps/renderer/src/preview/directoryPreview.ts` | 预览模式专用 `PreviewDirectorySource`（基于 `fixtures.ts` + `usePreviewHistory.ts`，严格隔离真实数据并服从 `marks`）。 |
| `renderer` | `apps/renderer/src/sidebar/directory/__tests__/directory.test.ts` | 纯逻辑单测：五维身份防跨区碰撞、`AwaitingCatalog` 防空窗、`Outbox` 12 态、四档排序与草稿锚定、`CompletedTracker` 排误报、跨块 `CURSOR_STALE` 与旧端降级、单项目更新隔离。 |
| `renderer` | `apps/renderer/src/sidebar/directory/__tests__/ConversationDirectory.test.tsx` | 集成测试：可见行全生命周期 0 DOM 重建、虚拟列表滚动锚定与焦点保留、本机/SSH 动作强绑定与离线自动重连、旧客户端不收未知事件、双语 `zh → en → zh` 切换。 |
| `scripts` | `scripts/sidebar-directory-perf.mjs` | 侧栏性能基准探针（覆盖 500 / 2,000 / 5,000 会话、深分叉、超大家族、15 项目并发、120ms SSH RTT，拆分纯内存 vs `node:sqlite`、IPC/磁盘/渲染/LoAF 指标）。 |

### 7.2 修改文件（MODIFY）

| 包 / 模块 | 文件路径 | 具体改动点 |
| --- | --- | --- |
| `client-contract` | [`packages/client-contract/src/index.ts`](file:///D:/Project/omp-studio-wt-content/packages/client-contract/src/index.ts) | `ClientBootstrap` 新增 `readonly historyDirectory?: true;`。 |
| `client-contract` | [`packages/client-contract/src/lifecycle.ts`](file:///D:/Project/omp-studio-wt-content/packages/client-contract/src/lifecycle.ts) | `ClientEvent` 新增 `kind: "history.changed"`。 |
| `client-contract` | [`packages/client-contract/src/read-models.ts`](file:///D:/Project/omp-studio-wt-content/packages/client-contract/src/read-models.ts) | 新增 `HistoryCatalogChange`、`SessionDirectoryIndexInput/Entry/Result`、`SessionDirectoryDetailsInput/Row/Result`；`ResidentSessionRow` 增补 `readonly lastTurnOutcome?: "completed" | "interrupted";`。 |
| `client-contract` | [`packages/client-contract/src/operations.ts`](file:///D:/Project/omp-studio-wt-content/packages/client-contract/src/operations.ts) | 注册 `"history.directoryIndex"` 与 `"history.directoryDetails"` 查询映射；`OutboxEntry` 增补可选 `readonly submittedAt?: string;`。 |
| `client` | [`packages/client/src/reducer.ts`](file:///D:/Project/omp-studio-wt-content/packages/client/src/reducer.ts) | ① 处理 `case "history.changed":` 仅推进 `cursor`；② 加固 `default:` 未知事件分支同样推进 `cursor`（防未来协议演进再出游标断档）。 |
| `client` | [`packages/client/src/studio-client.ts`](file:///D:/Project/omp-studio-wt-content/packages/client/src/studio-client.ts#L293) | `streamProgressOnly` 纳入 `action.event.kind === "history.changed"`，阻止目录事件唤醒 `stateListeners` / `AppShell`。 |
| `studio-host` | [`packages/studio-host/src/session-catalog.ts`](file:///D:/Project/omp-studio-wt-content/packages/studio-host/src/session-catalog.ts) & [`index.ts`](file:///D:/Project/omp-studio-wt-content/packages/studio-host/src/index.ts) | 抽出复用 header/activity/lineage/pins 解析函数；导出 `session-catalog-index.js` 与 `session-catalog-cache.js`。 |
| `host-client-api` | [`packages/host-client-api/src/events.ts`](file:///D:/Project/omp-studio-wt-content/packages/host-client-api/src/events.ts#L59) | `HostEventSeed` 补齐 `history.changed`；`HostEventBus.subscribe` 支持每连接 `{ acceptHistoryChanged?: boolean }` 与 `historySubscriberCount` 引用计数，并对旧连接投影同游标兼容 `state.changed`。 |
| `host-client-api` | [`packages/host-client-api/src/services.ts`](file:///D:/Project/omp-studio-wt-content/packages/host-client-api/src/services.ts) | `HostSessionCatalogProvider` 增加可选 `directoryIndex?`、`directoryDetails?`、`onChanged?`、`notifyMutated?`、`dispose?`。 |
| `host-client-api` | [`packages/host-client-api/src/facade/shared.ts`](file:///D:/Project/omp-studio-wt-content/packages/host-client-api/src/facade/shared.ts) | `FacadeSubscriptions` 增加 `"history"` 槽。 |
| `host-client-api` | [`packages/host-client-api/src/facade.ts`](file:///D:/Project/omp-studio-wt-content/packages/host-client-api/src/facade.ts) | ① 修复 `residentsEqual`（去掉 `lastActivityAt`，补齐 `lastTurnError` / `lastTurnOutcome` / `sessionKind`）；② `subscribe()` 透传每逻辑连接 `acceptHistoryChanged` 标志，仅在 `historySubscriberCount > 0` 时转发 `catalog.onChanged` → `bus.emit(history.changed)`；③ `bootstrap()` 返回 `historyDirectory: true`。 |
| `host-client-api` | [`packages/host-client-api/src/facade/history.ts`](file:///D:/Project/omp-studio-wt-content/packages/host-client-api/src/facade/history.ts) | 注册 `"history.directoryIndex"`（支持有界不可变 `snapshotId` 续读 + 唯一输入校验）与 `"history.directoryDetails"`（唯一输入校验）；归档/解档/删除完成后调用 `notifyMutated`。 |
| `transport-web` | [`packages/transport-web/src/browser-client.ts`](file:///D:/Project/omp-studio-wt-content/packages/transport-web/src/browser-client.ts#L112) & [`server.ts`](file:///D:/Project/omp-studio-wt-content/packages/transport-web/src/server.ts#L289) | 新版 `BrowserClient` WS 订阅发送 `historyEvents: true` 并增加普通 Web 端 `events.ready` 订阅就绪屏障（旧服务端安全退化）；`server.ts` 按单条 WebSocket 连接绑定 `acceptHistoryChanged`，隔离同一 `session.view` 下的新旧标签。 |
| `desktop` | [`apps/desktop/src/ipc.ts`](file:///D:/Project/omp-studio-wt-content/apps/desktop/src/ipc.ts)、[`ipc-validation.ts`](file:///D:/Project/omp-studio-wt-content/apps/desktop/src/ipc-validation.ts)、[`web/server.ts`](file:///D:/Project/omp-studio-wt-content/apps/desktop/src/web/server.ts)、[`remote/server.ts`](file:///D:/Project/omp-studio-wt-content/apps/desktop/src/remote/server.ts#L120)、[`remote/transport.ts`](file:///D:/Project/omp-studio-wt-content/apps/desktop/src/remote/transport.ts) | Desktop IPC、Web 服务端与 SSH `remote/server.ts` 均按单条逻辑连接传递 `acceptHistoryChanged`（SSH 随 `peer` 断开自动释放，后连的旧 SSH 客户端天然为 `false`）；Web WS 响应 `events.ready`。 |
| `desktop` | [`apps/desktop/src/runtime-session.ts`](file:///D:/Project/omp-studio-wt-content/apps/desktop/src/runtime-session.ts) | 透传 `lastTurnOutcome`；剔除 `lastResidentsFingerprint` 中的 `lastActivityAt` 噪点；标题/重绑变化时通知 `catalogIndex.notifyMutated`。 |
| `desktop` | [`apps/desktop/src/session-commands.ts`](file:///D:/Project/omp-studio-wt-content/apps/desktop/src/session-commands.ts) | `createWorkspaceSessionCatalog` 接入共享 `SessionCatalogIndex`；全量会话写操作（含 `session.tree.navigate`）完成后调用 `notifyMutated`。 |
| `desktop` | [`apps/desktop/src/host-factory.ts`](file:///D:/Project/omp-studio-wt-content/apps/desktop/src/host-factory.ts)、[`host-composition.ts`](file:///D:/Project/omp-studio-wt-content/apps/desktop/src/host-composition.ts)、[`conversation-coordinator.ts`](file:///D:/Project/omp-studio-wt-content/apps/desktop/src/conversation-coordinator.ts)、[`delivery-journal.ts`](file:///D:/Project/omp-studio-wt-content/apps/desktop/src/delivery-journal.ts)、[`remote/host.ts`](file:///D:/Project/omp-studio-wt-content/apps/desktop/src/remote/host.ts) | 全 Host（Desktop 独立 Host、Chat、所有 `openContext` 子上下文、Web 守护、SSH/WSL 远端 Host）共享同一个 `SessionCatalogIndex` 实例；`conversation-coordinator` 受理时写入稳定 `submittedAt`（随 `delivery-journal.ts` 持久化）并在确认落盘后触发 `notifyMutated`；退出时统一 `dispose()`。 |
| `renderer` | [`apps/renderer/src/shellMemory.ts`](file:///D:/Project/omp-studio-wt-content/apps/renderer/src/shellMemory.ts) | `shouldRecordShellEvent` 排除 `history.changed`。 |
| `renderer` | [`apps/renderer/src/workspaces/ExecutionTargets.tsx`](file:///D:/Project/omp-studio-wt-content/apps/renderer/src/workspaces/ExecutionTargets.tsx) | 暴露只读 `subscribeInventory` / `getInventorySnapshot` / `listConnectedTargets()` 给 `ConversationDirectoryHub`。 |
| `renderer` | [`apps/renderer/src/conversationWorkspace/store.ts`](file:///D:/Project/omp-studio-wt-content/apps/renderer/src/conversationWorkspace/store.ts)、[`PersistentWorkbenchShell.tsx`](file:///D:/Project/omp-studio-wt-content/apps/renderer/src/conversationWorkspace/PersistentWorkbenchShell.tsx)、[`shellBridge.ts`](file:///D:/Project/omp-studio-wt-content/apps/renderer/src/conversationWorkspace/shellBridge.ts)、[`projectReads.ts`](file:///D:/Project/omp-studio-wt-content/apps/renderer/src/conversationWorkspace/projectReads.ts) | 持有唯一 `directory: ConversationDirectoryHub`（`real`/`demo` 隔离）；焦点变更通知 `markViewed` 清完成态；侧栏直连 `store.directory` 脱离 `ViewState` 刷新链；`ProjectReads` 移除重复侧栏 `history.list` 缓存失效。 |
| `renderer` | [`apps/renderer/src/sidebar/AppSidebar.tsx`](file:///D:/Project/omp-studio-wt-content/apps/renderer/src/sidebar/AppSidebar.tsx)、[`sessionArchiveCoordinator.ts`](file:///D:/Project/omp-studio-wt-content/apps/renderer/src/sidebar/sessionArchiveCoordinator.ts)、[`sessionTitle.ts`](file:///D:/Project/omp-studio-wt-content/apps/renderer/src/sidebar/sessionTitle.ts)、[`expandMemory.ts`](file:///D:/Project/omp-studio-wt-content/apps/renderer/src/sidebar/expandMemory.ts)、[`forkTree.ts`](file:///D:/Project/omp-studio-wt-content/apps/renderer/src/sidebar/forkTree.ts)、[`SessionPathRow.tsx`](file:///D:/Project/omp-studio-wt-content/apps/renderer/src/sidebar/SessionPathRow.tsx) | `AppSidebar` 瘦身至 ~480 行并委托 `<ConversationDirectory />`；`sessionArchiveCoordinator` 对接 `TargetDirectoryController` 写 tombstone；`sessionTitle.ts` 承接纯标题函数；`expandMemory.ts` 解除 200 上限；`forkTree.ts` 仅保留持久化记忆；`SessionPathRow` 适配扁平连线与单例菜单。 |
| `renderer` | [`apps/renderer/src/workbench/AppShell.tsx`](file:///D:/Project/omp-studio-wt-content/apps/renderer/src/workbench/AppShell.tsx)、[`WorkbenchCanvas.tsx`](file:///D:/Project/omp-studio-wt-content/apps/renderer/src/workbench/WorkbenchCanvas.tsx)、[`types.ts`](file:///D:/Project/omp-studio-wt-content/apps/renderer/src/workbench/types.ts) | 移除 ~500 行临时行胶水与 `[0, 2000, 8000]` 盲刷定时；移除 `onProvisionalSessionChange`；`ShellChrome` 精简历史/临时行字段；动作回调升级为接收强绑定 `DirectoryActionTarget`。 |
| `renderer` | [`apps/renderer/src/history/useSessionTitles.ts`](file:///D:/Project/omp-studio-wt-content/apps/renderer/src/history/useSessionTitles.ts)、[`useSessionRename.ts`](file:///D:/Project/omp-studio-wt-content/apps/renderer/src/history/useSessionRename.ts)、[`notifications/useActivityCoordinator.ts`](file:///D:/Project/omp-studio-wt-content/apps/renderer/src/notifications/useActivityCoordinator.ts) | `useSessionTitles` 取消 15s 盲询与报错清空，改为只按虚拟可见行与 `history.changed` 增量检查；`useSessionRename` 与 `useActivityCoordinator` 改接 `ConversationDirectoryHub`。 |
| `renderer` | [`apps/renderer/src/styles/sidebar.css`](file:///D:/Project/omp-studio-wt-content/apps/renderer/src/styles/sidebar.css)、[`i18n/locales/zh.ts`](file:///D:/Project/omp-studio-wt-content/apps/renderer/src/i18n/locales/zh.ts)、[`en.ts`](file:///D:/Project/omp-studio-wt-content/apps/renderer/src/i18n/locales/en.ts) | 清理旧 `.fork-family` `:has(~ ...)` / `.t-meta` `max-width` / `.project-body`（保留 `.tree-children` 给文件树）；成对补齐离线缓存与重连双语文案。 |
| `tests / docs` | 见 §7.4 冲突测试迁移表、[`doc/feature-index.md`](file:///D:/Project/omp-studio-wt-content/doc/feature-index.md)、[`docs/architecture/renderer-and-workbench.md`](file:///D:/Project/omp-studio-wt-content/docs/architecture/renderer-and-workbench.md)、[`scripts/core-suites.mjs`](file:///D:/Project/omp-studio-wt-content/scripts/core-suites.mjs) | 显式迁移已变更产品规则的旧测试；更新功能索引、架构文档与核心门禁名单。 |

### 7.3 删除 / 退役文件（DELETE，在 Phase 4 全部切换与验证通过后执行）

- [`apps/renderer/src/sidebar/TargetProjectHistory.tsx`](file:///D:/Project/omp-studio-wt-content/apps/renderer/src/sidebar/TargetProjectHistory.tsx)
- [`apps/renderer/src/sidebar/provisionalThread.ts`](file:///D:/Project/omp-studio-wt-content/apps/renderer/src/sidebar/provisionalThread.ts)（纯标题函数已迁入 `sidebar/sessionTitle.ts`）
- [`apps/renderer/src/sidebar/useProjectHistories.ts`](file:///D:/Project/omp-studio-wt-content/apps/renderer/src/sidebar/useProjectHistories.ts)
- [`apps/renderer/src/sidebar/useSidebarActivity.ts`](file:///D:/Project/omp-studio-wt-content/apps/renderer/src/sidebar/useSidebarActivity.ts)
- [`apps/renderer/src/sidebar/ForkTreeRow.tsx`](file:///D:/Project/omp-studio-wt-content/apps/renderer/src/sidebar/ForkTreeRow.tsx)
- 旧内部实现单测：`provisionalThread.test.ts`、`useProjectHistories.test.ts`（断言全部升级迁入 `sidebar/directory/__tests__/`）。

> **明确保留**：`SidebarFold.tsx`（供 `WorkspaceTree.tsx` & `preview/surfaces.tsx` 复用）、`ThreadSpin.tsx`、`ThreadTrailingSlot.tsx`、`historyMetadataSync.ts`（供 `HistoryPage` 复用）。

### 7.4 既有测试冲突与显式迁移表（解决评审第四节测试冲突）

| 现有测试文件 | 原断言（旧产品规则） | 新版 v1.1 迁移方向（对齐已锁定产品决策） |
| --- | --- | --- |
| [`AppSidebar.runningFirst.test.tsx:149`](file:///D:/Project/omp-studio-wt-content/apps/renderer/src/sidebar/AppSidebar.runningFirst.test.tsx#L149) | `running` 排在用户 `pinned` 之上 | 迁移断言为 **`pinned` 稳居 `running` 之上**，并补充 `pinned > waiting > running > idle` 与跨页运行项（通过 `directoryIndex`）确定性排序用例。 |
| [`AppSidebar.completedPin.test.tsx:168`](file:///D:/Project/omp-studio-wt-content/apps/renderer/src/sidebar/AppSidebar.completedPin.test.tsx#L168) | `completed` 抢位排到 `idle` 及用户 `pinned` 之上 | 迁移断言为 **「已完成」仅显示行尾徽章、绝不改变行位**，并补充「点击查看即清除」「`compacting → idle` / `interrupted` 不误显已完成」「10 分钟静默退回时间且不跳位」用例。 |
| `AppSidebar.{draftIcon,errorIcon,forkTree,projectRowMenu,provisional,residentTitle,threadRowMenu}.test.tsx` | 经旧 `ShellChrome` 注入 `projectHistories`/`provisionalThreads` | 适配通过测试辅助挂载 `ConversationDirectoryHub`，保留全部用户可见行为回归校验。 |

---

## 8. 分阶段落地计划、基准门禁与修订后验收口径

建议基于 `feat/conversation-content` 新建独立工作树（如 `feat/sidebar-directory`），按 **Phase 0 → Phase 4** 推进：

| 阶段 | 核心交付 | 独立切片验证 & 回退边界 |
| --- | --- | --- |
| **Phase 0 · 基线采样、SQLite 压测与快速止血** | ① 落地 `scripts/sidebar-directory-perf.mjs`，在 500 / 2,000 / 5,000 会话（含长中文标题）、深分叉、15 项目、120ms SSH RTT 下拆分现状 I/O、IPC、渲染、LoAF 耗时占比；② 做「纯内存索引 vs `node:sqlite` 可重建缓存」对照基准并增补 **3 项专项压测**：(a) 外部 CLI 持续追加 JSONL 并发读取 5,000 条目录、(b) Host 异常强杀后 SQLite 恢复与 JSONL 对账、(c) 目录索引持续更新期间 `control` 车道审批/取消/停止响应延迟；③ 先落修复 `runtime-session.ts` + `facade.ts` 的 `emitResidents` / `residentsEqual` 去重缺陷并补透传 `lastTurnOutcome`。 | `npm run check -- --only studio-host` / `host-client-api` / `desktop`；纯增量止血与基准定型，零 UI 风险。 |
| **Phase 1 · Host 索引、可重建缓存与双向兼容协议** | 落地 `client-contract`（`historyDirectory`、`history.changed`、`history.directoryIndex`、`history.directoryDetails`、`OutboxEntry.submittedAt`）、`HostEventSeed`、`HostEventBus` 逻辑连接级 Opt-in 与同游标 `state.changed` 兼容投影、`reducer.ts`（含 `default:` 推进游标防御）、`studio-client.ts`（`streamProgressOnly`）、`transport-web` 普通 Web `events.ready` 屏障与按连接隔离、`remote/server.ts` 按 `peer` 隔离、`SessionCatalogIndex`（有界不可变快照 + 工作区级 `workspaceRevision`/`detailsRevision` + 统一脏队列 + 锁/损坏分离 SQLite 缓存）。 | `npm run check -- --only client-contract`, `client`, `studio-host`, `host-client-api`, `transport-web` + `session-catalog-index.test.ts` + 混合版本兼容测试；旧 `history.list` 完整保留，前端未切前零影响。 |
| **Phase 2 · 单权威跨主机目录 Store 与单项目隔离** | 落地 `sidebar/directory/{types,identity,sorting,completedTracker,treeProjection,projectStore,targetController,directoryHub,scrollAnchor}.ts` 与 `preview/directoryPreview.ts`，完整覆盖五维作用域键、`AwaitingCatalog`、Outbox 12 态、`authorityEpoch+revision+generation` 栅栏、旧 Host 降级与离线温和缓存。 | `directory.test.ts` 全量通过；未切 UI 前可随时独立回退。 |
| **Phase 3 · 扁平虚拟化 UI、滚动锚定与无抖动微交互** | 落地 `ConversationDirectory.tsx`、`ProjectHeaderRow.tsx`、`ConversationThreadRow.tsx`、`OfflineBannerRow.tsx`、`DirectoryRowMenu.tsx`、`directory.css`；接入 `ConversationWorkspaceStore`、`PersistentWorkbenchShell` 与 `AppSidebar`；迁移并更新全部 `AppSidebar.*.test.tsx`。 | `ConversationDirectory.test.tsx` + 迁移后的全套 `AppSidebar.*.test.tsx` + `npm run check -- --only renderer`（含 `check-renderer-motion.mjs`、`check-renderer-selects.mjs`、`i18n.test.ts`）+ 预览/真实双模式与 `zh → en → zh` 实测。 |
| **Phase 4 · 胶水清理、旧模块退役与全量基准验收** | 清理 `AppShell.tsx` / `WorkbenchCanvas.tsx` 胶水与 `[0, 2000, 8000]` 轮询，退役 5 份旧文件，更新 `doc/feature-index.md`、`docs/architecture/renderer-and-workbench.md`、`scripts/core-suites.mjs`，复跑 Phase 0 基准脚本产出对照报告。 | `npm run check -- --production` 全绿 + Phase 0 vs Phase 4 全场景基准报告达标。 |

### 修订后的拟议验收口径（需在 Phase 0 基准机校准，分列报告）

| 验收维度 | 修订后精准口径（拟议目标，区别于实测结论） |
| --- | --- |
| **零闪烁与身份守恒** | ① **持续处于视口内的可见行**在「草稿输入 → 发送准备 → Bound → AwaitingCatalog → 落盘命名 → 归档」全过程中 DOM 重建次数 = **0**（允许滚出视口后的正常虚拟化卸载，且聚焦/菜单/拖拽/离开行受 `rangeExtractor` 保留）；② 任意项目的 `history.changed` 或 B 项目新增运行项期间，A 项目页外祖先/运行项消失帧数 = **0**；③ 跨本机/SSH 切窗整栏重挂次数 = **0**。 |
| **排序确定性与滚动稳固** | ① 100% 满足 `Pinned > Waiting > Running > 自然活跃时间`；② 「已完成」仅在后台正常完成时出现、点开即清且不改排位；③ 同一数据集任意异步到达顺序输出完全一致；④ 连续编辑草稿不引起兄弟草稿互跳；⑤ 上方插入/重排/归档时，视口顶部锚定行偏移误差 ≤ `1 px`；⑥ 「展开更多 +N」在移出分叉、新建草稿与 > 200 会话场景下全部准确。 |
| **分层性能与查询拆分** | ① **后端目录读取分三口径报告**：首次无缓存冷建索引 / 有 `node:sqlite` 缓存冷启动 / 内存热读（分别采集 500 / 2,000 / 5,000 会话、深分叉 depth=8、百分支超大家族、15 展开项目、120ms RTT SSH 场景的 P50/P95/Max）；② **单次发送开销分四项统计**：逻辑目录查询数、实际 IPC 往返数、磁盘文件读取数、语义更新推送数（热态下磁盘仅增量读 1 个变动文件，消除 0/2/8s 9 次盲刷）；③ **渲染与帧预算**：流式期间非语义 `state.changed` 触发的目录重渲染次数 = **0**；单行标题变动仅重算 1 个 `ProjectDirectoryStore`、仅重渲染 1 个 `ConversationThreadRow`；DOM 挂载行数受控于 `ceil(viewportHeight / rowHeight) + 2 * overscan + retainedRows`；快速滚动与悬停扫过分列报告帧间隔 P95/P99、LoAF（`> 50 ms`）数量与最长阻塞耗时。 |
| **协议兼容与多形态** | 自动化回归覆盖：① 新 Client ↔ 新 Host；② 新 Client ↔ 旧 Host（无 `historyDirectory`）；③ **混合版本 1：同一 Web Session 同时打开新旧浏览器标签**（新标签收 `history.changed`，旧标签收同游标兼容 `state.changed`，零 `cursor gap`、零重渲染）；④ **混合版本 2：新版 SSH 客户端断开后，旧版 SSH 客户端接入同一存活远端 Host**（零 `cursor gap`）；⑤ 5,000 长中文会话在 120ms RTT + 并发写入下多块快照续读零饥饿完成；⑥ Desktop 独立 Host / Web 共享 Host / 已连接与离线缓存 SSH & WSL（含点击缓存行自动重连）；⑦ Preview（`marks=on/off`）与 `zh → en → zh` 实时切换零丢态。 |
