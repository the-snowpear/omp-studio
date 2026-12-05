# 新建对话性能修复与工作台架构升级执行计划（P0 + P1）

> **适用角色**：Orchestrator（统筹、接口对齐、集成、门禁验收）与并行 Workers（按文件边界分工实现与自测）。\
> **目标仓库**：`omp-studio`\
> **协作前必读**：[`AGENTS.md`](../AGENTS.md)、[`doc/feature-index.md`](./feature-index.md)、[`docs/localization.md`](../docs/localization.md)、[`docs/session-switch-refactor-20261110.md`](../docs/session-switch-refactor-20261110.md)。

---

## 1. 问题背景与核心根因

当前在桌面端（MDI 模式）点击「新建对话」时，会出现 **页面加载慢、全界面卡死数秒至十几秒无法操作、输入框不可点击、模型显示为空/`—`、历史对话不显示，随后突然一起恢复** 的严重体验退化。

代码审查确认的 4 条叠加根因：

1. **草稿页误触 `omp.exe` 冷启动（头号瓶颈）**\
   新建草稿打开 `openSessionContext` 时 `sessionRef.current === undefined`（`apps/desktop/src/host-composition.ts`）。`ComposerModelPicker` 挂载即请求 `models.get`，触发 `StudioHostClientFacade.#ensureModelRuntime()`（`packages/host-client-api/src/facade.ts`）→ `openSessionContext.runtimeSession.ensure()` → `pool.openContextSession(target, { kind: "fresh" })`（`apps/desktop/src/runtime-session.ts`），**在用户未发任何消息前就冷启动一个全新的 `omp.exe --mode studio-host` 进程**，并落盘空 `.jsonl` 文件、阻塞全局 `serialized()` 队列，且因驻留池不做空闲淘汰而遗留空进程。
2. **整棵 `<TargetApp>` 卸载重建 + 全区域 `inert` 锁死**\
   `startDraftInView` / `openFromDirectory` 生成全新 `document.id`，导致 `Workspace` 按 `key="real:${record.id}"` 卸载整棵旧 `<TargetApp>`（含 `AppShell`、`AppSidebar`、`AppTopbar`、`DockProvider`、`ChipComposer`）并从零挂载。新实例以 `state.loading = true` 启动，给 `.convo-wrap`（含输入框与模型选择器）和 `SharedSurface`（`conversationTitle` / `right` / `bottom`）全部挂上 `inert` 和全屏遮罩 `.cw-content-loading`。
3. **Electron Main 进程热路径同步阻塞**\
   - `openSessionContext.bootstrap()` 强等 `projects.list` 对全部已注册工作区目录执行 `lstat`。
   - `ConversationEmpty` 挂载即无缓存请求 `usage.get`，`omp-usage-adapter.ts` 在 Main 线程执行同步 `DatabaseSync` 扫描 400 天 `messages` 表并周期性起 `omp stats --summary` 子进程，直接冻住 Main 事件循环。
4. **历史对话未预填 + 绕过缓存 + 空文件缓存失效风暴**\
   - 新 `<TargetApp>` 只预填 `workspaces`，未预填 `state.model.history`。
   - `ConversationEmpty` 请求 `history.list` 未传 `workspaceId`，触发 `client.ts` 显式绕过 `ProjectReads` 缓存，穿透到 `session-catalog.ts` 全盘扫描。
   - `session-catalog.ts` 对无标题活 `.jsonl` 文件每次跳过 `headerCache` 重读头尾；而每次点击「新建对话」误启 `omp.exe` 都会落盘一个空无标题 `.jsonl`，导致扫描雪球越滚越大。

---

## 2. 总目标与验收标准（SLO）

| 维度 | P0 完成后目标 | P1 完成后目标 |
|---|---|---|
| **点击「新建对话」响应** | 首帧 `< 100ms` 呈现欢迎页与可用输入框；不再出现长时间白屏/遮罩锁死 | 侧栏/顶栏/导航栏/项目树 **0 卸载重建**，仅切换中心会话槽，视觉零闪烁 |
| **输入交互** | 首帧输入框可点击、聚焦、打字、粘贴图片/文件；极速发送自动排队等上下文就绪 | 同左；草稿态修改模型/思考/审批参数零延迟，首条发送时一次建会话 |
| **模型显示** | 不再显示空白/`—`；复用已有常驻 Runtime 或配置默认角色立显 | 环境级只读模型/能力/命令清单与会话进程彻底解耦，冷启动与多窗口均秒显 |
| **历史对话显示** | 侧栏与欢迎页「最近对话」首帧直接展示，不穿透全盘重扫 | 侧栏常驻零重建 + 历史缓存按工作区稳定命中 |
| **进程与磁盘副作用** | 连续点 10 次「新建对话」不发消息：**新增 `omp.exe` 进程数 = 0，新增空 `.jsonl` 文件数 = 0** | 同左；并发会话启动互不因单队列死等 |

---

## 3. 全局架构红线（所有 Worker 必须遵守）

1. **严守依赖方向与边界（`scripts/architecture.test.mjs`）**：
   - `apps/renderer` 不可 import Node 内置模块或 `electron`。
   - 仅 `apps/desktop` 可依赖 `electron`，仅 `apps/renderer` 可依赖 `react`。
   - 不在 `packages/studio-protocol/src/contracts/` 新增重复校验器，不写 `validate*Result` / `validate*Event` 输出校验器。
2. **严守模型授权安全边界**：
   - 推荐目录 / `models.yml` 配置 **永不** 冒充 Runtime 已验证的 `availableModels`（`availability.status` 必须如实区分 `"verified"` 与 `"unverified"`）。
   - 不同 Host authority / 凭据命名空间（例如本机 Desktop vs 远端 SSH Host）绝不共享模型可用性缓存。
3. **预览模式与真实模式严格互斥**：
   - 所有 Renderer 改动必须同时检查预览开/关两侧行为，禁止把 mock 写进 Host / transport / reducer；保持 `PREVIEW_MODE_SWITCH_ENABLED` 单点定义。
4. **国际化双语完整（`docs/localization.md`）**：
   - 任何新增或修改的用户可见文案（含提示、tooltip、ARIA、状态标签）必须同一次提交补齐中英文，通过 `useI18n()` 动态响应 `zh → en → zh` 切换，不可在模块顶层固化语言。
5. **动效与 CSS 规则（`scripts/check-renderer-motion.mjs`）**：
   - 禁止在组件 CSS 写字面时长、裸 `ease*`/`cubic-bezier()`、`transition: all` 或重复 `@keyframes`。
6. **Runtime 补丁约束**：
   - 默认不改 `omp-patch/`。若 P1 中确实需要修改上游/overlay Runtime 代码，必须严格走 `npm run omp:overlay:apply` → 修改 `omp-patch/vendor/oh-my-pi` → `npm run omp:patches:regen`，并跑 `npm run omp:verify:patches`。
7. **测试原则**：
   - 只测用户可感知行为与真实回归，不为内部辅助函数或畸形输入写冗长校验测试；不得为了过测修改现有夹具绕开真实约束。

---

## 4. 阶段总览与依赖拓扑

```text
[Phase P0：止血与热路径优化]
  Wave P0-A（3 Workers 并行，文件零重叠）
    ├── Worker P0-1：Host 模型读取解耦 + 阻止草稿误启 omp.exe + bootstrap 去同步 lstat
    ├── Worker P0-2：Host 磁盘热路径（usage.get 缓存与非阻塞 + session-catalog 空文件优化 + registry availability 节流）
    └── Worker P0-3：Renderer 草稿首帧解锁 inert + 模型默认立显 + 历史预填与缓存对齐
          │
          ▼
  [Gate P0] Orchestrator 联调集成 + 切片 & 全量核心检查 + P0 里程碑提交
          │
          ▼
[Phase P1：有边界的中等架构升级]
  Wave P1-A（Orchestrator 主导：冻结 P1 接口契约与拆分边界，5~10min）
          │
          ▼
  Wave P1-B（2 Tracks 并行，Host 与 Renderer 边界清晰）
    ├── Track P1-1（Worker P1-Host）：环境级只读能力共享层 + 草稿零进程配置提交 + runtime-session 队列去粗粒度串行
    └── Track P1-2（Worker P1-Renderer）：持久化工作台壳（Persistent Workbench Shell，拆分 Shell 与 Conversation 内容槽）
          │
          ▼
  [Gate P1] Orchestrator 终验收（npm run check -- --production + 回归清单 + 性能核验）
```

---

## 5. Phase P0 详细分工与任务书

### Worker P0-1：Host 模型读取解耦 & 停止草稿误启 `omp.exe`

- **写权限文件范围（独占）**：
  - `apps/desktop/src/runtime-session.ts`
  - `apps/desktop/src/host-composition.ts`
  - `packages/host-client-api/src/facade.ts`
  - `packages/host-client-api/src/types.ts`（或 `HostRuntimeAccess` 声明所在文件）
  - 对应单测：`packages/host-client-api/test/runtime-model-snapshot.test.ts`、`apps/desktop/test/` 中与 `openContext` / `runtime-session` 相关测试
- **禁止修改**：`apps/renderer/**`、`packages/host-client-api/src/omp-usage-adapter.ts`、`packages/studio-host/**`。
- **核心问题与改动要求**：
  1. **只读借用已有常驻 Worker，禁止 `models.get` 触发 `{ kind: "fresh" }`**
     - 在 `apps/desktop/src/runtime-session.ts` 暴露只读查找方法（如 `anyConnectedSession(preferredWorkspaceId?: string): DesktopRuntimeSession | undefined`）：在当前 pool 的 `residents` 中按「同 `workspaceId` 健康常驻 → 任意健康常驻」顺序返回已连接 session；**绝不进入 `serialized()`、绝不调用 `launchWorker`、绝不改变 `activeSessionId`**。
     - 在 `HostRuntimeAccess` 增加只读探针能力（例如 `readModelSession?: () => { controller: StudioRuntimeSessionController; snapshot: OperatorStateSnapshot } | undefined`）以及可选标志区分「当前 context 是否为显式懒草稿（`deferRuntimeForModelRead?: boolean`）」。
     - 在 `apps/desktop/src/host-composition.ts` 的 `openSessionContext` 中：
       - 将 `readModelSession` 接入 `pool.anyConnectedSession(workspace.current?.workspaceId)`。
       - 当 `scope?.sessionId === undefined`（新建草稿）且尚未绑定 `sessionRef.current` 时，**`models.get` 绝不能调用 `ensure()` → `open({ kind: "fresh" })`**！
     - 在 `packages/host-client-api/src/facade.ts` 的 `#queryModels()` 中：
       - ① 若当前 context 已绑定 `sessionRef` + `snapshot`，沿用原逻辑读取。
       - ② 若当前 context 未绑定 `sessionRef`，先尝试从 `runtime.readModelSession?.()` 获取同 Host authority 下的健康常驻 session，直接通过 `this.#modelReads.read(...)` 读取 `models.available.read`（保持租约释放、retry 与 `isCurrent` 校验，**绝不把借用 session 绑进当前草稿的 `sessionRef`**）。
       - ③ 若当前 Host 确实 0 个常驻 Worker：
         - 在显式草稿/懒上下文下（`deferRuntimeForModelRead` 为 true），直接快速返回 `withRuntimeModels(await service.get(), undefined, ...)`，不冷启动新 `omp.exe`、不落盘空 `.jsonl`。
         - 对于非懒上下文（如单上下文兼容路径）或显式 `models.refresh` 命令（`facade.ts:3164`），保留原有 `#ensureModelRuntime()` 契约，避免破坏 `ModelConfigPage` 主动刷新与 `runtime-model-snapshot.test.ts` 的既有行为。
  2. **解除 `openSessionContext.bootstrap()` 对 `projects.list` 全盘 `lstat` 的同步等待**
     - 检查 `host-composition.ts:1260` 的 `if (root.seams.workspaces) await facade.query({ queryName: "projects.list", input: {} });`。
     - 核查为何此处原本需要调用 `projects.list`（若仅为了预热/对齐活跃项目，改为使用轻量内存列表或非阻塞刷新，由 P0-2 在 `workspace-registry` 侧配合提供免 `lstat` 快读，或此处不再阻塞 `bootstrap()` 返回）。
  3. **测试与自检**：
     - 补充单测验证：① 空草稿 `openContext({ workspaceId })` 后调 `models.get`，当池内已有常驻 Worker 时返回 `availability.status === "verified"` 且 **不启动新 Worker、草稿 `sessionRef` 仍为空**；② 当池内无任何 Worker 时，草稿 `models.get` 快速返回 `unverified` 配置且 **不启动新 Worker**；③ 原有 `runtime-model-snapshot.test.ts` 全部通过。
     - 运行：`npm run check -- --only host-client-api` 与 `npm run check -- --only desktop`。

---

### Worker P0-2：Host 磁盘热路径优化（`usage.get`、`session-catalog.ts`、`workspace-registry.ts`）

- **写权限文件范围（独占）**：
  - `packages/host-client-api/src/omp-usage-adapter.ts`
  - `packages/host-client-api/src/omp-workspace-adapter.ts`
  - `packages/studio-host/src/session-catalog.ts`
  - `packages/studio-host/src/workspace-registry.ts`
  - 对应单测：`packages/host-client-api/test/`（usage/workspace 相关）、`packages/studio-host/test/`（catalog/registry 相关）
- **禁止修改**：`apps/renderer/**`、`packages/host-client-api/src/facade.ts`、`apps/desktop/src/**`。
- **核心问题与改动要求**：
  1. **`omp-usage-adapter.ts`：缓存 SQLite 聚合 + 非阻塞子进程同步**
     - 在 `readUsageDb` 外层增加按 `(dbPath, mtimeMs, size, localDayKey)` 命中的结果缓存：只要 `stats.db` 未变化且未跨本地零点，直接返回内存缓存，**避免每次打开新对话都在 Main 线程执行同步 `DatabaseSync` 全表扫描**。
     - `syncOnce()`（`omp stats --summary` 子进程）改为 **stale-while-revalidate**：若已有可用缓存或 `stats.db` 已存在，立即返回 DB 读取结果，并在后台异步触发超过节流窗口（30s）的 `syncOnce()`（做好单飞去重与错误吞吐，不阻塞本次 `usage.get` 返回）。仅当无缓存且 DB 不存在时才前台等待。
  2. **`session-catalog.ts`：消除无标题空 `.jsonl` 导致的 `headerCache` 失效风暴**
     - 审查 `cachedSessionHeader`（`packages/studio-host/src/session-catalog.ts:233-270`）：当前任何 `!hitHasTitle` 的活 `.jsonl` 每次扫描都强制重读头尾。
     - 优化策略：
       - 在 `CachedHeader` 中记录 `checkedAtMs` 以及是否为空会话（例如 `messageCount === 0` 或 `size <= HEADER_ONLY_THRESHOLD`）。
       - 当 `hit.mtimeMs === metadata.mtimeMs && hit.size === metadata.size` 且：
         - 若该文件已有标题（`hitHasTitle`），直接命中（保持原行为）；
         - 若无标题但文件距上次 `mtimeMs` 已经超过原地写标题的竞态窗口（如 `now - hit.checkedAtMs < 2_000` 或 `now - metadata.mtimeMs > 15_000` 且 `size` 未变），复用缓存，避免历史遗留的几十上百个无标题/空 `.jsonl` 文件每次 `history.list` 都被反复 `open + read + tail-scan`！
       - 保留刚刚写入/刚更新的活跃无标题会话在短窗口内能够立即观测到原地 `updateSessionTitle` 写回。
     - 补充单测：构造多个无标题旧 `.jsonl` + 一个刚更新原地标题的 `.jsonl`，验证旧文件命中缓存不重读，刚改标题的会话能正确刷新。
  3. **`workspace-registry.ts` / `omp-workspace-adapter.ts`：避免高频全盘 `lstat`**
     - 给 `refreshAvailability()` 增加并发单飞（in-flight dedupe）与短 TTL（如 5s，支持 `{ force?: boolean }`）：`forgetUnavailable` / `open` / `remove` 传 `force: true` 强校验；常规 `list()` 命中 TTL 时直接返回内存态，防止每次打开上下文重复并发 `lstat` 慢盘/网络盘路径。
  4. **测试与自检**：
     - 运行：`npm run check -- --only studio-host` 与 `npm run check -- --only host-client-api`。

---

### Worker P0-3：Renderer 首帧秒开（解除草稿 `inert`、模型立显、历史预填与缓存对齐）

- **写权限文件范围（独占）**：
  - `apps/renderer/src/App.tsx`
  - `apps/renderer/src/workbench/WorkbenchCanvas.tsx`
  - `apps/renderer/src/conversationWorkspace/Context.tsx`
  - `apps/renderer/src/conversationWorkspace/projectReads.ts`
  - `apps/renderer/src/ComposerModelPicker.tsx`
  - `apps/renderer/src/conversation/ConversationEmpty.tsx`
  - `apps/renderer/src/i18n/**`（仅当确需新增文案时，必须中英同步）
  - 对应单测：`apps/renderer/src/App.modelSelection.test.tsx`、`apps/renderer/src/conversationWorkspace/client.test.ts` 及新增草稿首帧行为测试
- **禁止修改**：`packages/**`、`apps/desktop/**`。
- **核心问题与改动要求**：
  1. **解除新建草稿的全页 `inert` 锁死与遮罩**
     - 识别「可首帧交互的草稿态」：MDI 模式下 `mdi !== null && !mdi.document.ref.sessionId && (preview || state.model.workspaces !== undefined)`（即新建草稿，没有历史正文要加载，且项目目录已从 `mdi.store.catalog` 同步预填）。
     - 在此草稿态下，即使 `state.loading` 仍在等待 `openContext` / `bootstrap` 落定：
       - `WorkbenchCanvas.tsx` 不应给 `.convo-wrap` 挂 `inert={true}`，也不应渲染遮挡整块的 `.cw-content-loading`。
       - `App.tsx` 传给 `ShellReadinessContext` 的 `ready` 对该草稿态直接为 `true`（或只在 `SharedSurface` 真正加载历史会话且无数据时加 `inert`），确保顶栏、侧栏、右侧栏、底栏与输入框全部首帧可点击、可聚焦、可输入。
     - **发送安全兜底**：确认用户在 `openContext` 尚未完成前就敲字并按回车发送时，`sendPrompt` / `session.create` 通过 `createConversationClient` 内部的 `await ready()` 自动排队完成，不会丢失首条消息或发往旧会话。
  2. **模型选择器在未绑定草稿态即刻显示默认模型（不再显示 `"—"`）**
     - 审查 `ComposerModelPicker.tsx:465-492`：当前真实模式下 `pick = snapshotPick(snapshot, data?.roles ?? [])`，当 `snapshot === undefined` 时直接返回 `null` 导致 pill 显示 `"—"`。
     - 优化：
       - 新增只读展示回退：当 `!preview && snapshot === undefined && data !== undefined`（尚未启动会话的纯草稿态），从 `data.roles` 取 `default` 角色（或首个非空 `primary` 角色）作为草稿默认显示模型（可保留清晰语义：尚未创建会话，发送时将使用该默认模型，**不要伪造 runtime snapshot**）。
       - 避免组件挂载时重复无意义请求；在 `menuOpen` 打开时允许刷新 `models.get` 以获取最新列表；若 `data.availability?.status === "unverified"`，仍展示用户配置的角色与已配置供应商模型，并在菜单顶部用中英双语温和提示未连接 Runtime 时的行为（点击选择模型后会自动按需初始化会话）。
       - **注意**：检查 `ComposerModelPicker` 的 `useEffect` 依赖项 `[menuOpen, preview, client, refreshKey, zh]`——现在关闭菜单时 `menuOpen` 从 `true → false` 也会再发一次 `models.get`！修掉这个多余请求（仅挂载、`refreshKey`/`preview`/`client` 变化、或 `menuOpen` 从 `false → true` 时拉取）。
  3. **历史对话首帧立显 + 消除 `ConversationEmpty` 缓存穿透**
     - 在 `App.tsx:95-99` 的 `useReducer` 惰性初始化里，若 `mdi` 存在且可确定 `workspaceId`，直接从 `mdi.store.history(executionTarget.id).getSnapshot()[workspaceId]?.model` 同步预填 `state.model.history`！这样欢迎页「最近对话」第 1 帧就有数据。
     - 在 `WorkbenchCanvas.tsx:2369` 传给 `<ConversationEmpty>` 增加 `workspaceId={workspaceId}`；在 `ConversationEmpty.tsx:87-98` 请求 `history.list` 时显式带上 `workspaceId`（若 `workspaceId` 存在），使其命中 `ProjectReads` 缓存，不再穿透 Host 全盘重扫。
  4. **`usage.get` 接入客户端共享缓存并延后至首帧绘制后**
     - 在 `projectReads.ts` 或 target 级共享缓存中为 `usage.get` 增加短时共享缓存（如 30s TTL，stale-while-revalidate），避免每次点「新建对话」重挂 `ConversationEmpty` 都立刻向 Host 发全新 `usage.get`。
     - `ConversationEmpty.tsx` 挂载时若有缓存直接显示，刷新延后到首帧 `requestAnimationFrame` + `setTimeout(..., 0)` 之后执行，不与上下文打开抢占。
  5. **测试与自检**：
     - 确认预览模式（`?preview=1` 和 `?preview=1&marks=off`）下草稿、模型、历史、热图全部正常，无假数据泄漏到真实模式。
     - 检查中英文实时切换 `zh → en → zh` 无残留。
     - 运行：`npm run check -- --only renderer`（以及 `i18n.test.ts` 若改了字典）。

---

### Gate P0（Orchestrator 负责）

1. 检查 P0-1 / P0-2 / P0-3 的改动边界与接口衔接（特别是 `openSessionContext` 的 `bootstrap()` 与 `workspace-registry` 的快读、`models.get` 的 `unverified` 返回与 `ComposerModelPicker` 的默认角色展示）。
2. 执行完整校验：
   ```bash
   npm run check
   ```
3. 核验核心回归点：
   - `runtime-model-snapshot.test.ts`、`client.test.ts`、`App.modelSelection.test.tsx` 全绿。
   - 确认 `scripts/architecture.test.mjs`、`scripts/check-renderer-motion.mjs` 无违规。
4. 形成 **P0 阶段提交（checkpoint commit）** 与简短验证摘要，再进入 P1。

---

## 6. Phase P1 详细分工与任务书（有边界的架构升级）

### Wave P1-A：接口契约冻结（Orchestrator 执行）

在启动 P1 两个并行 Track 前，由 Orchestrator 在 1 轮内确认并冻结以下边界，写入简短接口约定后下发给两个 Worker：
1. **Host 侧（Track P1-1）不破坏 `client-contract` 向后兼容**：
   - 如需在 `StudioHostClientFacade` / `DesktopHostComposition` 内新增环境级共享能力服务，优先作为 Host 内部实现升级；如确需扩展 `client-contract` 字段，必须保持可选字段向后兼容（照顾旧版远端 SSH Host）。
2. **Renderer 侧（Track P1-2）明确 Shell 与 Conversation 的 Props / Context 边界**：
   - 明确哪些状态留在 Workspace Shell 层（NavRail、AppSidebar、项目列表、项目历史、`ExecutionTargets`、全局页面路由、共享 Dock 宿主的稳定 DOM），哪些状态留在 `ConversationDocumentHost`（会话 `StudioClient`、流式引擎 `useConversation`、Composer 草稿、会话级审批/Plan/Telemetry/Agents/Changes 面板）。

---

### Track P1-1（Worker P1-Host）：环境级只读能力共享 + 草稿严格零进程 + 启动队列解耦

- **写权限文件范围（独占）**：
  - `packages/host-client-api/src/`（新增 `shared-environment-reads.ts` 或扩展 `facade.ts` / `runtime-model-snapshot.ts`）
  - `apps/desktop/src/project-read-services.ts`
  - `apps/desktop/src/host-composition.ts`
  - `apps/desktop/src/runtime-session.ts`
  - `apps/desktop/src/session-commands.ts`
  - 对应测试：`packages/host-client-api/test/`、`apps/desktop/test/`
- **核心架构升级项**：
  1. **引入 Authority 级 `SharedRuntimeReadCache`（挂在 `DesktopHostComposition` / `ProjectReadServices`）**
     - 维护同一 Host authority 下最近一次由真实健康 Runtime 产出的只读投影：
       - **模型可用性快照缓存**（键包含 `modelsYmlHash + configYmlHash + authDbMtime + runtimeVersion + locale`；任何 `models.*` 写命令或凭据变更立即失效，绝不跨 authority/远端共享）。
       - **基线能力清单与命令清单模板**（供未绑定会话的草稿页用于展示斜杠命令菜单与基础可用性，同时区分「环境级只读能力」与「需要活会话的写能力」）。
     - 任何 Resident 上线、重连或执行 `models.available.read` 后自动刷新共享层；草稿页 `models.get` 在 0ms~5ms 内直接返回同命名空间已验证模型，无需再向 Worker 发分页请求，也永不启动新 `omp.exe`。
  2. **草稿零进程全链路闭环（含草稿态模型/思考/模式预设）**
     - 确保草稿态即使尚未创建会话，用户也能无延迟完成以下操作，并在发送第一条消息时一次性通过 `session.create` 应用：
       - 选择模型 / 思考等级 / 审批模式 → 若尚未建会话，不再提前起进程落盘空 `.jsonl`（与 Track P1-2 约定：Renderer 草稿态先本地暂存选定 `model` / `thinking` / `approvalMode`，在真正发送首条消息执行 `session.create` 时原子传入并应用；现有已有会话仍直发命令）。
  3. **拆解 `runtime-session.ts` 全局 `serialized()` 粗粒度阻塞**
     - 审查 `apps/desktop/src/runtime-session.ts` 中共享单条 `queue` 的所有操作：
       - 将**只读查询**（`sessionFor`、`anyConnectedSession`、`listResidents`）彻底保持无锁。
       - 将 **跨不同 `sessionId` 的 Worker 启动** 与 **同一 `sessionId` 的生命周期操作** 区分开（按 `sessionId` / `workspaceId` 分桶锁 + 仅在修改全局 `activeSessionId` / 维护模式 / 全局退出时加全局栅栏），避免 A 会话慢启动（如 MCP 超时）把 B 会话的切换或新消息阻塞 30 秒。
  4. **可选评估项（不强制，由 Orchestrator 拍板）**：
     - 若经 P0 + P1-1 实测后首条消息冷启动延迟仍偏高，可单独评估 **单槽 Warm Standby Worker（最多 1 个）**；注意该特性需要 Runtime 延迟执行 `ensureOnDisk()`，涉及 `omp-patch/overlay/packages/coding-agent/src/studio/studio-host-mode.ts`，**默认本轮不碰 `omp-patch/`**，如决定实施须另起单独任务并严格走 `omp:patches:regen` 与 `omp:verify:patches`。
- **测试与自检**：
  - 新增并发测试：模拟 Worker A 启动挂起 5s，验证 Worker B 或空草稿 `models.get` 立即完成不被阻塞；验证修改 `models.yml` / OAuth 登录登出后共享模型缓存立刻失效不返回脏数据。
  - 运行：`npm run check -- --only host-client-api`、`npm run check -- --only desktop`。

---

### Track P1-2（Worker P1-Renderer）：持久化工作台壳（Persistent Workbench Shell）

- **写权限文件范围（独占）**：
  - `apps/renderer/src/conversationWorkspace/**`
  - `apps/renderer/src/App.tsx`
  - `apps/renderer/src/workbench/AppShell.tsx`
  - `apps/renderer/src/workbench/WorkbenchCanvas.tsx`
  - `apps/renderer/src/workbench/AppTopbar.tsx`
  - `apps/renderer/src/sidebar/**`
  - `apps/renderer/src/ComposerModelPicker.tsx`
  - 对应渲染测试：`apps/renderer/src/**/*.test.ts(x)`
- **核心架构升级项（落地 `docs/session-switch-refactor-20261110.md` 下一优先项）**：
  1. **将工作台固定壳从 `ConversationDocumentHost` 提升至 `ConversationWorkspace` 常驻**
     - 梳理当前通过 `SharedSurface` Portal 挂载且在每次切换文档时都被销毁重建的壳组件：
       - `navigation`（`AppNavRail`）
       - `sidebar`（`AppSidebar` + 项目列表 + 项目历史 + 文件树 / Skills 抽屉触发器）
       - 顶栏全局铬与标题栏（`title`）
       - 全局页面路由容器（`settings` / `model-config` / `capabilities` / `agent-hub` / `history` / `diagnostics`）
     - 改造为：**在 `ConversationWorkspace` 层持久挂载上述壳层组件**，由活跃文档通过轻量 store/selector 向壳层提供当前激活会话的只读摘要（标题、选中会话 ID、当前 workspaceId、当前 route、连接状态、写操作回调注册表），**切换或新建对话时壳层组件与 DOM 节点 0 卸载、0 重建**。
  2. **收敛 `ConversationDocumentHost` 为轻量会话内容载体**
     - 每个 `ConversationDocumentHost` 只负责：
       - 该文档的 `StudioClient` 上下文与订阅
       - 中心对话视图（`ConversationPane` / `ConversationEmpty`）
       - 底部 `ChipComposer` + 草稿本地状态（包含 P1-1 约定的草稿预设 `pendingModel` / `pendingThinking` / `pendingApprovalMode`，发送首条消息时一次提交建会话，选模型零等待）
       - 属于该文档的 Dock 面板内容与浮窗/分屏投影
     - 复用空草稿：如果当前主视图已经是一个**尚未输入内容且未绑定会话的空草稿**，再点「新建对话」（同项目）直接聚焦输入框，不再无谓销毁再建一个新 `document.id`。
  3. **完整保留 MDI 多窗口与兼容性**
     - 多窗口浮窗（`float`）、原生独立子窗（`native`）、分屏（`snap`）、拖拽会话、最小化胶囊、窗口标签栏、预览模式（`preview` / `marks=off`）、中英文实时切换（`zh → en → zh` 不丢草稿、不丢图片身份、不重载壳）必须全部保持正常。
  4. **测试与自检**：
     - 新增渲染行为测试：
       1. 在 MDI 模式下从已有会话点击「新建对话」，断言 `AppSidebar` DOM 节点引用保持同一个实例（未 unmount/remount）、输入框立即可聚焦输入、模型与历史立即可见。
       2. 在新建草稿态切换语言 `zh → en → zh`，草稿输入文本、预设模型和图片附件不丢失。
       3. 连续点击两次同项目「新建对话」不重复销毁重建文档。
     - 运行：`npm run check -- --only renderer`。

---

## 7. Gate P1 最终验收与交付清单（Orchestrator 负责）

1. **自动化门禁（必跑全绿）**：
   ```bash
   npm run check -- --production
   npm run check -- --only host-client-api --all
   npm run check -- --only studio-host --all
   npm run check -- --only desktop --all
   ```
   （如改动过 `omp-patch/`，追加 `npm run omp:verify:patches`；如改动过 i18n 字典，确认 `i18n.test.ts` 通过。）
2. **关键手工/行为验收清单**：
   - [ ] 冷启动后首次点「新建对话」：输入框首帧可点击打字、无遮罩卡死、模型显示默认角色、侧栏与欢迎页历史立即显示。
   - [ ] 已有活跃会话时连续点 5 次「新建对话」且不发消息：检查任务管理器/诊断日志，**无新增 `omp.exe` 进程、无新增空 `.jsonl` 文件**。
   - [ ] 在新建草稿中切换模型/思考强度后发送第一条消息：按所选模型正确创建会话并流式回复，历史列表正确出现该会话。
   - [ ] 已有大量历史会话（含无标题历史）下点「新建对话」：无主进程卡顿，无重复全盘扫描风暴。
   - [ ] 多窗口浮窗 / 分屏 / 拖拽会话 / 切回旧会话功能正常。
   - [ ] 预览模式开/关切换正常，不出现演示数据泄漏或真实数据被覆盖。
   - [ ] 同一页面执行 `zh → en → zh` 切换：全部文案立即切换，草稿文本与状态不丢失。
3. **最终交付物**：
   - 分阶段清晰的 Git 提交（P0 与 P1 分开提交，方便定位与回退）。
   - 向用户汇报：① 修改文件清单与核心设计变化；② 实测命令与测试结果；③ 未覆盖的平台/连接场景（例如 macOS / Linux / SSH 远端如未实测须如实注明）。
