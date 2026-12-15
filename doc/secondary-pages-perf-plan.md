# 二级页面加载性能诊断与靶向架构升级技术方案（P0 → P1 → P2）

> **文档性质**：经源码全链路逐行核验与构建产物实证校准后的工程实施方案（可直接用于排期与交接开工）。  
> **适用角色**：Orchestrator（统筹、接口对齐、集成、门禁验收）与并行 Workers（按模块无重叠分工实现与自测）。  
> **目标仓库**：`omp-studio`  
> **开工前必读**：[`AGENTS.md`](../AGENTS.md)、[`doc/feature-index.md`](./feature-index.md)、[`docs/localization.md`](../docs/localization.md)、[`docs/session-switch-refactor-20261110.md`](../docs/session-switch-refactor-20261110.md)。

---

## 1. 背景与核心结论

当前桌面端与 Web 工作台在进入及往返切换二级页面——尤其是 **供应商与模型配置页（`ModelConfigPage`）**，以及 **能力中心（`CapabilitiesPage`）、设置页（`SettingsPage`）、历史页（`HistoryPage`）、统计页（`StatisticsPage`）** 时，存在明显的白屏等待、列表展开掉帧与二次进入重复转圈现象。

2026 年 11 月完成的会话切换重构（`ProjectReadServices` + 有界首屏缓存 + 归档 Worker）在 24 会话合成基准中已将生产版 A/B 对话切换的绘制代理指标（Paint p95）从 `649.3 ms` 压降至 `259.0 ms`（缓存命中后 `177.1 ms`），但**该共享读取与渐进首屏机制尚未收口覆盖到二级页面**。

### 架构选型结论

| 路线 | 工程范围 | 解决能力与局限 | 决策 |
|---|---|---|---|
| **路线 A：仅做单页止血** | 仅修 `ModelConfigPage` 重复请求、折叠不建树、拆编辑器 | 可快速缓解供应商页单次主线程卡顿；但离页仍卸载失忆、能力中心/设置页重复扫盘与只读命令触发的 IPC 快照/顶层重绘风暴仍在 | **仅作 P0 起点** |
| **路线 B：同源靶向分层升级** | 复用既有 `ConnectionReads` / `SharedProjectReads` + 导航预热与动态拆包 + Host 磁盘解析缓存 + Runtime 只读通道规整 | **系统消除四层叠加瓶颈**；零新增第三方运行时依赖，严守 `AGENTS.md` 分层、模型授权边界、乐观锁 `contentHash` 与旧版远端 Runtime 向下兼容 | **采纳实施方案** |
| **路线 C：引入 TanStack Query / Redux 重写** | 重写 `@omp-studio/client` 与全部二级页状态流 | 违背单一状态边界，且**完全无法解决** CodeMirror 静态打入首屏、Host 双重 YAML 解析 / 同步 SQLite、Runtime `refreshIfStale()` 网络阻塞及只读命令跨进程回执开销 | **明确排除** |

> **实测边界说明**：本方案根因定位基于当前仓库源码与 `apps/renderer/dist/assets/` 生产构建产物的静态全链路核验。各环节实际毫秒占比随本机供应商/模型规模（如 OpenRouter/LiteLLM 大目录）、插件数量及 SSH/WSL 网络 RTT 浮动；**开工第一步须按第 5 节打点采集施工前基线，每阶段合入后同口径复测。**

---

## 2. 经源码核实的四层叠加根因

```mermaid
flowchart LR
  A["1. 导航壳与静态包体<br/>120ms 离场延迟 + useEffect 懒加载<br/>首进拉取 ~1.48MB JS (含 CodeMirror)"] --> B["2. 挂载期重复请求<br/>双份 agents.definitions.get<br/>loadRuntimeModels 跑两遍 + 串行翻页"]
  B --> C["3. Host / Runtime 读取管线<br/>N+2 跳串行 Bridge + 尾端重传第0页<br/>poll/refreshIfStale 阻塞 + 双重 YAML/SQL"]
  C --> D["4. 渲染与只读命令回流<br/>6 页签同挂 + 折叠模型行全量建树<br/>只读命令夹带全量快照触发 App 双重绘"]
```

### 2.1 第一层：导航退场串行等待、离页卸载失忆与静态巨包

1. **双向 120ms 退场过渡阻塞与离页失忆**
   - `apps/renderer/src/workbench/AppShell.tsx:131-150, 3987-4111`：全部 11 个二级页面通过 `lazyPanel` 声明，并以 `<DeferredPanel key={pageRoute}>` 条件分支承载。工作台主区 `.app-body` 在进入二级页时使用 `hidden` 常驻保活（`L4118`），而二级页切走后整个组件实例被卸载，已拉取的 `data`、`runtimeModels`、`nativeAuth` 等状态全部销毁，再次进入只能从 `null` 占位重跑全套初始化。
   - 非减弱动效下（`motionReduced() === false`），`AppShell.tsx:687-689` 对 `wantPage` 套了 `useDeferredKey(wantPage)`，二级页互切时 `apps/renderer/src/SecondaryPage.tsx:99-102` 又套了 `useDeferredKey(route, pageOrder)`。无论**从工作台点进二级页**还是**跨二级页互切**，都必须先等完 `PAGE_EXIT_MS = MOTION_MS.fast = 120ms`（`pageTransition.ts:31`）渲染旧视图，120ms 后才开始挂载目标页面组件。
2. **`lazyPanel` 缺少预热且延后到 `useEffect` 才发起 `import()`**
   - `apps/renderer/src/DeferredPanel.tsx:20-47`：`lazyPanel(load)` 未暴露 `.preload()` 接口；首次打开时首帧先 commit 渲染 `<span className="spinner" />`，等 `useEffect` 执行时才触发动态 `import()`，串行叠加在 120ms 退场之后。
3. **重型编辑器与隐藏子面板静态打入首屏依赖图**
   - `apps/renderer/src/ModelConfigPage.tsx`（2,711 行）在模块顶层静态导入了 `StructuredEditor`（`L33` 经 barrel `structured-editor/index.ts` 拉入 `@codemirror/state`、`@codemirror/view`、`@codemirror/language`、`@codemirror/lang-yaml`、`@codemirror/lang-json` 等）、`SubagentsPanel`（1,135 行）、`WebSearchPanel`（887 行）、`AccountStatusPane`（477 行）、`SessionOptionsPane`（439 行）、`ModelPresetsPane`（263 行）、`NativeModelAccessPane`（280 行）、`ModelSystemTemplates`（169 行）、`ModelCompactionPane`（162 行）以及 3 份预览 Fixture（共 594 行）。
   - 核查 `apps/renderer/dist/assets/` 实测产物：首次打开默认「供应商」列表页时，`ModelConfigPage-*.js`（`398.8 KB`）顶层静态 `import` 直接拉取 `codemirror-*.js`（`967.9 KB`）及语言/子面板 chunk，渲染进程必须先加载求值约 **1.48 MB JS + 145 KB CSS**。且 `ModelSystemTemplates`（经 `CapabilityEditor`）与 `SubagentsPanel` 内部也静态导入了 `StructuredEditor`。

### 2.2 第二层：挂载期重复请求与冗余命令分页

1. **双倍无缓存 `agents.definitions.get` 并发扫盘**
   - `ModelConfigPage.tsx:209-217` 的 `refresh()` 为计算页签角标 `agentCount`，在 `Promise.all` 中并发请求 `models.get` 与 `agents.definitions.get`（任一慢都会拖慢首屏 `setData(next)`）。
   - 同时处于 `hidden` 状态的 `<SubagentsPanel>` 被同步挂载（`L2674-2686`）：虽然 `visible` 透传给了 `useAgentAccountPools`，但 `apps/renderer/src/SubagentsPanel.tsx:277-308` 自身的 `refresh()` 未检查 `visible`，挂载即无条件再次请求 `agents.definitions.get` 并回调 `onCount`。
   - Host 侧 `packages/host-client-api/src/facade/workspace.ts:515-529` 的 `#queryAgentDefinitions()` 无任何缓存或在途合并，导致项目、用户与插件目录下的 `.md` 子代理定义及 frontmatter 在同一时刻被扫描解析两遍。
2. **`loadRuntimeModels()` 默认跑两遍、切页签清空重拉且每页全量重算**
   - `ModelConfigPage.tsx:245-253` 拉取 `runtimeModels` 的 `useEffect` 依赖数组为 `[client, preview, tab, data, runtimeAvailable, sessionId]`：初挂 `data === null` 跑第 1 轮，`models.get` 返回执行 `setData(next)` 后因 `data` 变更立即作废第 1 轮再跑第 2 轮；在 `providers` / `roles` / `websearch` 三页签间切换每次都会先 `setRuntimeModels([])` 清空再重拉。
   - `apps/renderer/src/models/runtimeModels.ts:6-23` 用 `client.command("runtime.models.list", { limit: 200 })` + `waitReceipt` 串行翻页；Runtime 侧 `omp-patch/overlay/packages/coding-agent/src/studio/services/workbench-service.ts:426-443` 无分页快照，**每一页请求都重调 `modelRegistry.getAvailable("all")`、全量映射并执行 `localeCompare` 排序**。而在现代已连接 Runtime 下，`models.get` 返回的 `data.availableModels` 已来自同一 `modelRegistry.getAvailable("all")` 且字段严格为其超集。
3. **其余并发请求**：初挂同时还发出 `models.auth.providers.read`（在 `model-auth-service.ts:171` 执行 `await auth.credentials.revalidate()`，跳过 `poll()` 短路无条件全表读取解密重验凭据池）与 `client.command("runtime.settings.get", { keys: ["providers.maxInFlightRequests"] })`（`ProviderLimitField.tsx:18-28`）。

### 2.3 第三层：Host 与 Runtime 模型读取管线的串行多跳与同步开销

1. **未就绪场景阻塞等待 `#ensureModelRuntime()` 最多 30 秒**
   - `packages/host-client-api/src/facade/models.ts:186-212`：`SharedRuntimeReadCache` 仅对新建未绑定会话的冷草稿（`deferredDraft && shared`）开放读取。当无自身连接快照且无法借用同工作区常驻会话（`readModelSession()` 为空）时，`#queryModels()` 先 `await this.#ensureModelRuntime()`（内置 `30,000 ms` 超时），握手完成或超时失败后才去读本地 `models.yml` 配置。
2. **Runtime 每次分页读取先跑 `poll()` + `refreshIfStale()`，暗藏在线网络刷新阻塞**
   - `omp-patch/overlay/packages/coding-agent/src/studio/services/model-roster-service.ts:186-210`：处理 `models.available.read` 时，无论是否携带 `operation.cursor`，都先串行执行 `await registry.authStorage.credentials.poll()` 与 `await registry.refreshIfStale()`，**最后在 `L209` 才进入 `if (operation.cursor)` 读取已有快照**。
   - 上游 `omp-patch/vendor/oh-my-pi/packages/coding-agent/src/config/model-registry.ts:1570-1590` 中，`refreshIfStale()` 若遇到在途 `#backgroundRefresh` 会直接 `await` 等待；若曾做过在线刷新且距今超过 `DEFAULT_CACHE_TTL_MS`（2 小时），更会主动发起并 `await` 一次 `"online-if-uncached"` 远程供应商网络刷新，导致单纯打开配置页被外部网络延迟拖住。
3. **快照双重 JSON 编解码与 Host 串行 `N + 2` 跳 Bridge 往返**
   - `omp-patch/overlay/packages/coding-agent/src/studio/services/model-available-snapshots.ts:54-122`：建快照时对最多 `10,000` 条模型逐条 `JSON.stringify` 存入数组，当场及每次 `read()` 分页时又逐条 `JSON.parse` 还原对象，随后经 Bridge socket 再次整帧序列化。
   - `packages/host-client-api/src/runtime-model-snapshot.ts:47-91`：`#attempt()` 在第 0 页返回后才做 `#pending` 同代合并；`#consume()` 先等第 0 页返回 → 串行 `await loadConfig()` 读盘 → 串行 `for` 循环拉第 `1..N-1` 页 → **尾端为防读盘期间跨代撕裂，又带 `first.cursor` 重调一次 `models.available.read`，把第 0 页最多 200 条模型原样重传一遍并丢弃返回值** → `finally` 中 `await release()`。以 600 模型（3 页）计，共穿越 **5 跳 Bridge + 1 跳 IPC = 6 跳跨进程往返 + 1 次串行读盘**。
4. **`omp-models-adapter.ts` 磁盘/YAML/SQLite 同步重复做功**
   - `packages/host-client-api/src/omp-models-adapter.ts` 与 `models-yml.ts`：
     - `resolvePaths()`（`L1360-1372`）串行执行最多 **5 次** `fs.access`；
     - `readModelsFile()`（`L1916`）与 `redactModelsYmlText()`（`L2029`）对同一份 `models.yml` 先后跑了 **两遍** `parseDocument(source, { keepSourceTokens: true })` 及 `.toString()`；
     - `readAuthData()`（`L1649-1709`）在 Electron 主进程同步打开 `node:sqlite` `DatabaseSync(agent.db)`，因把旧库兼容查询写在前面而非 `catch` 回退里，每次连跑 `SELECT DISTINCT provider` 与 `SELECT DISTINCT provider, credential_type` **两条 SQL**；
     - `createModelOriginStore().reader()`（`model-adaptation.ts:210-224`）无 mtime 缓存，每次重读并 `JSON.parse` `studio-model-origins.v1.json`；
     - `modelRoleStorage === "project"` 时（`L1934-1947`），项目级 `config.yml` 被 `readRolesFromConfigFile` 与 `readFallback` 独立读盘解析 **两遍**；
     - `withRuntimeModels()`（`L1262-1286`）在 `config.providers.map` 内对每个供应商执行 `available.filter(...)`，呈 **`O(P × M)`** 线性扫描（且内部反复调用 `presetGroups().flatMap(...)`）。

### 2.4 第四层：渲染层隐藏全量建树与「只读伪装命令」回流风暴

1. **6 个页签全量挂载 + 隐藏角色选择器击穿 `useMemo` + 折叠供应商全量建树**
   - `ModelConfigPage.tsx:1597-2708` 将 **`mcPanelPresets`、`mcPanelAccounts`、`mcPanelProviders`、`mcPanelRoles`、`mcPanelSubagents`、`mcPanelWebSearch` 共 6 个页签**全部同时挂载进 DOM，仅以 `hidden` 属性遮盖。
   - 隐藏的 `mcPanelRoles` 同步为 **16 个内置角色**（`BUILTIN_MODEL_ROLES`）+ $K$ 个自定义角色 + `ModelCompactionPane` 挂载 **`17 + K` 个 `<RoleModelPicker>`**；父组件每次渲染传入内联新构造的 `groupModelsByProvider(usable.filter(...), orderedProviders)`（`L2576`），直接击穿 `RoleControls.tsx:281` 的 `useMemo`；且 `RoleModelPicker` 在闭合态（`!open`）下仍无条件跑两遍 `flattenModelGroups` 与 `filteredGroups` 克隆。
   - 可见的供应商列表中，折叠容器 `<div className="pv-models-shell" aria-hidden={!open}>`（`L2270-2307`）未做 `open` 条件短路，一次性将所有折叠供应商下的全部 `provider.models.map`、每行 `rolesForModel()` 及含 **15 个底层 React Hook** 的 `<RoleAssignControl>` 全部渲染进 DOM。
2. **供应商网站图标异步完成逐个写盘并触发全页重绘 + 60s 整页时钟**
   - `ModelConfigPage.tsx:130, 214` 顶层调用 `useProviderIcons()` 并在 `refresh()` 后执行 `providerIconStore(false).remember(next.providers)`。`apps/renderer/src/models/providerIcon/providerIconStore.ts:146-174` 按站点 Origin 去重后（设未缓存站点数为 $M \le N$），发起拉取阶段的 `#set(..., false)` 不写盘且被 React 18 批处理合并；但**异步返回阶段每个站点完成都会同步执行 `localStorage.setItem("omp.providerIcons", JSON.stringify(...))` 并单独 `#emit()`**，驱动整个 2,711 行页面连同 6 个页签子树重渲染 **$M$ 次**。此外 `L78-82` 挂载即启动 60 秒 `updatePricingClock` 定时器，无条件触发整页重绘。
3. **跨二级页共病：高频只读接口走 `client.command` 的真实开销链路**
   - 二级页面中 10 个高频只读接口（`settings.registry.read`、`runtime.settings.get`、`runtime.models.list`、`models.presets.list`、`accounts.status`、`accounts.status.details`、`session.accounts.oauth.list`、`session.speed.get`、`session.warming.get`、`search.credentials.list`）均定义在 `RuntimeCommandInputMap`，前端走 `client.command(...)` + `waitReceipt(...)`。
   - **真实执行开销（经源码核准）**：
     - **锁与队列**：其中 9 个属于 `WORKBENCH_OPERATION_KINDS`，虽已在 `bridge-server.ts:48` 与 `command-arbiter.ts:17-20` 并发放行，但仍全部写 Host/Runtime 两端幂等账本并收发 `accepted` + `completed` 双回执；**唯独 `runtime.settings.get` 排入串行 `#dispatchQueue` 且被判为 `session-exclusive`（流式输出期间被阻塞或报 `BUSY_STREAMING`）**。
     - **快照序列化与跨 IPC 拷贝**：Runtime `bridge-dispatcher.ts:401-412` 的只读豁免名单未包含这 10 个接口，每次读完都白跑一次 `projector.commitStateChange()`（组装快照 + `structuredClone` + `JSON.stringify` 比对，因状态未变在 `state-projector.ts:880` 返回 `false`，不发 `state.changed`）；**但 Desktop 侧 `apps/desktop/src/session-commands.ts:809` 将全部 Workbench 命令结果包装成了 `{ snapshot: latest, result: receipt.result }`，导致每次只读命令完成都把整份 `OperatorStateSnapshot` 塞进 `command.receipt` 跨 IPC 传给 `StudioClientImpl` 并驻留 `state.commands`**！
     - **顶层 `App.tsx` 双重渲染**：每条命令的 `command.accepted` 与 `command.receipt` 在 `apps/renderer/src/App.tsx:205-216`（`shellMemory.ts:15-21, 46`）触发 **2 轮顶层 `TargetApp` 全树协调**。尤其在账户页签下，`SessionOptionsPane.tsx:126-141` 每 3 秒并发轮询 `session.speed.get` + `session.warming.get`，每 3 秒即制造 2 份全量快照跨 IPC 拷贝与 4 轮顶层 `App` 重绘。

### 2.5 其余四个高频二级页的专有瓶颈

- **能力中心（`CapabilitiesPage.tsx`）**：6 个页签虽用 `mountedTabs` 按需挂 DOM，但挂载时无视当前激活页签，一律先并发查 `skills.get`、`mcp.get`、`commands.getManifest`（未复用 `shellModelLoader.ts:49-53` 已缓存的 `commandManifest`），等 `skills.get` 返回后再串行查 `loadLearnedSkills` 与 `loadRuntimeSkills`；在技能页签内切换 `skillsView`（`local` / `learned` / `registry`）因 `refresh` 依赖 `skillsView`（`L378`）而触发整页全部接口重查。Host 侧 `skills.get` 有 30s `#sharedProjectRead` 缓存，但 **`mcp.get` 零缓存**，每次进页触发 `omp-mcp-adapter.ts:665-887` 重扫 12 类配置源；`skills.get` 未命中时 `omp-discovery/index.ts:36-172` 并发跑 10 个技能发现器与 `discoverPlugins()`，期间 `findRepoRoot`、`listOmpPluginRoots`、`listClaudePluginRoots` 各重复扫描 3 次，且遍历 `claudeRoots` 时串行 `await fs.realpath` 并重复读取同一个 `plugin.json`。
- **设置页（`SettingsPage.tsx`）**：已用 `visited` 按需挂载分组页签，但顶层静态捆绑了 **26 个直接子面板 + `customControls.tsx` 级联导入的 4 个编辑器（共 30 个新旧组件）** 及 `settingsPreview`；每次渲染（含搜索框每次按键）无 `useMemo` 直接重建 `Object.fromEntries(registry.items.map(...))`（`L311-313`）；`SettingsRegistryPane` 挂载走命令通道全量拉取 `settings.registry.read`，Runtime `settings-registry-service.ts:74-125` 先全量构造所有设置项（每项非密钥设置执行 2～4 次 `structuredClone`，回执入账本再整包克隆 1 次）最后才按 `tab` 过滤。
- **历史页（`HistoryPage.tsx`）**：离页卸载失忆；`HistoryFacade.#queryHistory()`（`facade/history.ts:195-230`）每次向 `catalog.list` 拉取工作区全量会话，内存过滤排序后再 `slice`；列表未虚拟化（默认最多 200 行全量挂载）；重进时无缓存重查 `session.lease.read`，超过 5s TTL 即走命令通道分批重查 `session.titles.inspect`。
- **统计页（`StatisticsPage.tsx`）**：离页销毁 `<iframe>`；重进先等 `stats.dashboard` 返回才挂载 `<iframe>`（`omp-usage-adapter.ts:38-48, 327-347` 冷启动先经历 `800ms` 探活超时，再拉起 `omp stats` 以 `250ms` 间隔轮询 `http://127.0.0.1:3847` 最长 `20s`）；且 `<iframe onLoad={onFrameLoad}>` 触发后（`StatisticsPage.tsx:82-97`）又冗余发了第 2 次 `stats.dashboard` 查询才撤下加载遮罩。

---

## 3. 全局架构红线与防回归约束（所有 Worker 必守）

1. **严守分层与静态检查门禁**：
   - 遵守 `scripts/architecture.test.mjs` 依赖方向，不新增输出校验器或重复契约校验器；
   - 组件 CSS 严守 `scripts/check-renderer-motion.mjs`，不写字面时长、裸 `ease*`/`cubic-bezier()` 或自建 `prefers-reduced-motion`；普通单选统一用 `AppSelect`。
2. **严守模型授权边界与 `contentHash` 乐观锁契约**：
   - `models.yml` 本地配置绝不冒充 Runtime 已验证的 `availableModels`（`availability.status` 必须严格区分 `"verified"` 与 `"unverified"`）；
   - **禁止让 Host `ModelsFacade.#queryModels()` 对连续 `models.get` 盲目返回 30s 静态旧缓存**——这会遮蔽外部编辑导致的 `contentHash` 变化并直接破坏核心单测 `packages/host-client-api/test/runtime-model-snapshot.test.ts`（`L79-101, L415-428`）。二次进页秒开通过 **Renderer 层 `ConnectionReads` SWR 首屏缓存 + Host `omp-models-adapter` 基于文件 `(mtimeMs, size)` 的解析缓存** 实现：既有 0ms 首屏呈现，又保证后台重验拿到实时准确的 `contentHash` 与权威可用列表。
   - **禁止把 `RuntimeModelSnapshotReads` 的 `release()` 改成脱离生命周期的悬空异步调用**：`runtime-model-snapshot.test.ts`（`L76, L98`）显式断言 `reads.read()` resolve 时 `runtime.leases.size === 0`，必须保留租约确定性释放语义。
3. **预览模式与真实数据严格互斥**：
   - 动态拆包 Fixture 后，确保顶栏「预览」开关热切换与 `?preview=1&marks=off` 正常工作、无闪烁或契约退化；绝不将任何 Mock 数据或回退逻辑写进 Host 或 `ConnectionReads` 真实缓存槽。
4. **多目标与实时多语言隔离（`docs/localization.md`）**：
   - Renderer 与 Host 缓存键必须包含目标连接身份（`ConnectionReads` owner / `authorityEpoch`）、`workspaceId`、`sessionId`（会话级视图）与 `locale`（`resolvedLanguage`）；同一已挂载页面执行 `zh → en → zh` 切换必须即时更新且不串语、不丢草稿。
5. **Runtime 补丁与向下兼容规程**：
   - **P0、P1 零协议变更、不触碰 `omp-patch/`**；
   - **P2 触碰 `omp-patch/overlay/` 时**，严格走 `npm run omp:overlay:apply` → 修改 vendor 工作区 → `npm run omp:patches:regen` → `npm run omp:verify:patches`；新增 `RUNTIME_VIEW_QUERIES` 必须带 capability 门控，连接未声明新能力的旧版远端/SSH Runtime 时自动回退旧 `client.command` 路径。

---

## 4. 分阶段落地方案与并行任务拆解（P0 → P1 → P2）

### 阶段 P0：零协议快速止血与热路径去重（预计 1.5–2 人日）

> **边界**：纯 Renderer 组件内部与 `packages/host-client-api` 适配器内部优化；零协议变更、不改 `omp-patch/`。可由 **Track P0-R** 与 **Track P0-H** 完全并行推进（文件零重叠）。

#### Track P0-R（Renderer 止血与按需建树）

1. **`apps/renderer/src/ModelConfigPage.tsx` & `apps/renderer/src/SubagentsPanel.tsx`**：
   - **消除双份 `agents.definitions.get`**：在 `SubagentsPanel.tsx:277-304` 为初始化 `useEffect` 增加 `if (!visible) return;` 守卫；同时将 `ModelConfigPage.refresh()` 中的 `agents.definitions.get` 从阻塞 `setData(next)` 的 `Promise.all` 中剥离为独立非阻塞更新，使 `models.get` 返回即可渲染首屏。
   - **安全收口冗余 `loadRuntimeModels()`（严防 3 处回归）**：
     - 当 `data?.availability?.status === "verified"` 时直接消费 `data.availableModels`，**完全跳过 `loadRuntimeModels()`**；仅在 `!preview && runtimeAvailable && data?.availability?.status === "unverified"`（兼容不支持 `models.available.read` 的旧远端 Runtime）时按需兜底拉取一次，并从 `useEffect` 依赖中移除会导致无谓重跑与切 tab 清空的 `tab` 分支重置；
     - **必改回调**：将 `<RuntimeCredentials onChanged={refreshRoleModels}>` 与 `<ModelCompactionPane onSaved={refreshRoleModels}>` 使用的 `refreshRoleModels`（`L1463-1467`）改为调用 `refresh()`（否则保存后角色可用模型不会刷新）；
     - **保留模块文件**：`apps/renderer/src/judgments/JudgeModelPane.tsx:9` 仍在独立引用 `apps/renderer/src/models/runtimeModels.ts`，切勿删除该文件。
   - **6 个页签改为 `visited` 按需挂载**：对齐 `SettingsPage` 做法，维护 `visitedTabs` 集合（初始仅含当前 `tab`），未访问过的页签（`mcPanelPresets`、`mcPanelAccounts`、`mcPanelRoles`、`mcPanelSubagents`、`mcPanelWebSearch`）不挂载子树，已访问页签切换时再用 `hidden` 保活。
   - **折叠供应商不挂载模型行**：`ModelConfigPage.tsx:2270-2307` 在 `!open` 时不执行 `provider.models.map`、`rolesForModel()` 与 `<RoleAssignControl>` 挂载；单个供应商展开且模型数 `> 80` 时采用分批展开或轻量虚拟列表。
   - **`updatePricingClock` 按需启用**：仅当当前数据中实际存在分时计价（`pricing?.timeBased`）模型且页面可见时才挂载 60s 定时器。
2. **`apps/renderer/src/models/config/RoleControls.tsx` & `ModelCompactionPane.tsx`**：
   - 在 `ModelConfigPage`（角色页签）与 `ModelCompactionPane` 中用 `useMemo` 稳定每个角色选择器的 `groups` 引用；
   - `RoleModelPicker` 在 `!open` 闭合态下跳过 `filteredGroups` 构造与两次 `flattenModelGroups()` 遍历，仅按当前 `value` O(1)/轻量查找按钮展示文案，展开下拉时再计算完整分组列表。
3. **`apps/renderer/src/models/providerIcon/providerIconStore.ts` & 图标叶子组件**：
   - 将 `useProviderIcons()` 从 `ModelConfigPage` 根组件下沉至实际展示图标的叶子组件（或按 `providerId` 细粒度 selector 订阅），使单个站点图标返回只重绘对应 `24×24` 图标节点，`ModelConfigPage` 根重绘降为 **0 次**；
   - 在 `providerIconStore` 中将异步完成后的 `localStorage.setItem("omp.providerIcons", ...)` 改为 `queueMicrotask` / `200ms` 防抖合并写入。
4. **`apps/renderer/src/CapabilitiesPage.tsx` & `workbench/AppShell.tsx`**：
   - 从 `AppShell` 向 `<CapabilitiesPage>` 透传 `shellModelLoader` 已缓存的 `commandManifest`，命中时不再重复请求 `commands.getManifest`；
   - 按当前激活页签按需拉取（例如首进 `skills` 页签只拉 `skills.get` + `loadRuntimeSkills`，切到 `mcp` 页签再拉 `mcp.get`），并将 `skillsView === "learned"` 的 `skills.managed.list` 拆为独立 `useEffect`，切换 `local / learned / registry` 子视图不再重查整页接口。
5. **`apps/renderer/src/SettingsPage.tsx` & `StatisticsPage.tsx`**：
   - `SettingsPage.tsx:311-313`：用 `useMemo` 缓存 `Object.fromEntries(registry.items.map(...))` 与派生 `registryRuntime`，避免搜索输入时逐键全量重建；
   - `StatisticsPage.tsx:82-97`：移除 `onFrameLoad` 中冗余的第 2 次 `client.query("stats.dashboard", {})` 探活，`<iframe>` `onLoad` 触发后直接进入 `ready` 状态。

#### Track P0-H（Host 磁盘/YAML/SQLite 解析去重与细粒度文件缓存）

1. **`packages/host-client-api/src/models-yml.ts` & `omp-models-adapter.ts`**：
   - **单次 YAML 解析兼顾脱敏**：新增单趟解析函数，一次 `parseDocument(source, { keepSourceTokens: true })` 同时产出 `toJS` 配置对象与脱敏后的 `generatedModelsYml`（或在原地克隆 AST 节点脱敏后 `.toString()`），砍掉第 2 遍全量 `parseDocument`；
   - **基于文件 `(path, mtimeMs, size)` 的细粒度解析缓存**：对 `models.yml(.yaml)` 与全局/项目 `config.yml(.yaml)` 缓存解析结果与 `contentHash`——文件未变时 0 CPU 直接复用，文件一旦被外部修改则 `stat` 立即失效重解（既消除重复解析，又 100% 保持 `contentHash` 实时准确与 `runtime-model-snapshot.test.ts` 通过）；
   - **项目级 `config.yml` 复用 `parsedOverride`**：在 `omp-models-adapter.ts:1934-1947`（`storage === "project"`）先读一次项目 `config.yml` 作为 `parsedOverride` 同时传给 `readRolesFromConfigFile` 与 `readFallback`；
   - **`resolvePaths()` 并行 `stat`**：将开头最多 5 次串行 `fs.access` 改为 `Promise.all` 并发探测；
   - **`readAuthData()` 单条 SQL + WAL 指纹缓存**：`omp-models-adapter.ts:1676-1700` 改为直接执行 `SELECT DISTINCT provider, credential_type FROM auth_credentials WHERE disabled_cause IS NULL`，仅当捕获到缺列异常（`no such column: credential_type`）时才在 `catch` 中回退单列查询；并按 `agent.db` + `agent.db-wal` + `agent.db-shm` 的 `(mtimeMs, size)` 缓存读取结果，无变更时不重复同步开关 `DatabaseSync`；
   - **`withRuntimeModels()` 降为 `O(P + M)`**：预先按 `provider` 构建 `Map<string, AvailableModelRecord[]>` 并缓存 `presetGroups()` 索引表，替代 `config.providers.map` 内的线性 `available.filter(...)`。
2. **`packages/host-client-api/src/model-adaptation.ts`**：
   - 为 `createModelOriginStore`（`L210-224`）补齐与上方 `createModelCatalogService` 同款的 `mtimeMs` 内存缓存（文件不存在时亦缓存负结果，按 `stat` 变化更新）。

---

### 阶段 P1：二级页 SWR 缓存收口、导航预热、动态拆包与只读重绘切断（预计 3–4 人日）

> **边界**：零 Runtime Bridge 协议变更，不触碰 `omp-patch/`。分 **Track P1-R** 与 **Track P1-H** 并行推进。

#### Track P1-R（复用 `ConnectionReads` SWR 首屏缓存 + 路由预热 + 动态拆包）

1. **复用 `conversationWorkspace/projectReads.ts` 建立二级页有界 SWR 首屏缓存**：
   - **不另建第二套孤立缓存**：直接基于 `apps/renderer/src/conversationWorkspace/projectReads.ts:90-139` 已有的 `ConnectionReads.metadata`（128 项 / 16 MiB 有界 `DisplayCache`，自带 `authorityEpoch` 切换清空与 `observe()` 写命令完成失效），封装通用 Hook（如 `useCachedSecondaryRead`）：
     - 缓存键严格绑定 `(workspaceId, name, authorityEpoch, sessionId, resolvedLanguage, subKey)`；
     - **SWR 行为**：二次进入 `ModelConfigPage`、`CapabilitiesPage`、`HistoryPage` 时，初始化 `useState` 同步从 `getConnectionCached` 读取上次有效快照**首帧 0ms 立显**（告别切页白屏与「正在读取本机配置」闪烁），同时后台照常发起真实 `query` 静默校验更新（确保 `ModelConfigPage` 拿到最新 `contentHash` 与权威 `availableModels`）；
     - 补齐 `ProjectReads.observe()`（`projectReads.ts:363-373`）中的写失效正则：新增 `mcp\.`、`agents\.definition\.`、`settings\.`、`accounts\.` 命令完成时的对应前缀失效。
2. **打破 120ms 退场串行锁与路由预载（`DeferredPanel.tsx` / `NavRail.tsx` / `SecondaryPage.tsx` / `AppShell.tsx`）**：
   - 为 `DeferredPanel.tsx` 的 `lazyPanel(load)` 增加幂等 `.preload(): Promise<T>` 方法，且在组件函数体内若 `load` 已在途则直接衔接该 Promise，不等挂载后 `useEffect` 才启动 `import()`；
   - 在侧边栏 `NavRail` 与 `SecondaryPage` 顶栏切换项的 `onPointerDown` / 键盘 `onFocus` 时调用目标页 `Panel.preload()`；
   - 点击路由跳转瞬间（不等 `PAGE_EXIT_MS = 120ms` 离场动画结束），立即并行启动目标二级页 Chunk 加载与核心只读 query 预取（写入 `ConnectionReads`），将加载耗时折叠进 120ms 过渡动画内。
3. **拆解 `ModelConfigPage` 与 `SettingsPage` 静态巨包**：
   - **彻底将 `codemirror`（~968 KB）移出 `ModelConfigPage` 首屏**：
     1. `ModelConfigPage.tsx:33` 改为直接从 `./structured-editor/parse` 导入纯 YAML 辅助函数（`extractYamlMapEntry` 等），避免经 `structured-editor/index.ts` barrel 拉入 CodeMirror；
     2. 将 `ModelConfigPage`、`ModelSystemTemplates`（内部 `CapabilityEditor`）与 `SubagentsPanel` 三处的 `StructuredEditor` 统一改为打开编辑抽屉/源码视图时按需 `lazyPanel` / 动态 `import()`；
     3. 将 `SubagentsPanel`、`WebSearchPanel`、`AccountStatusPane`、`SessionOptionsPane`、`ModelPresetsPane` 及 3 份预览 Fixture（仅 `preview === true` 时动态加载，对齐 `SettingsRegistryPane.tsx:54-55` 既有范式）改为按需动态分包。
   - **瘦身 `SettingsPage.tsx`**：将非默认分组面板、旧版 Runtime 回退组件（`LegacyRuntimeRows`、`Runtime1830Rows`、`RuntimeUpgradeRows`、`FeatureSettingsPane`、`NativePreferencesPane` 等）及 `./preview/settingsPreview` 改为按分组/条件动态 `import()`。

#### Track P1-H（Host 发现缓存、快照并行化与只读命令减负）

1. **`packages/host-client-api/src/facade/workspace.ts` & `omp-discovery/index.ts`**：
   - 将 `#queryMcp()` 与 `#queryAgentDefinitions()` 接入 `this.#sharedProjectRead(...)`（30s TTL + 并发在途合并），并在 `mcp.*`、`plugins.setEnabled`、`skills.*`、`agents.definition.*` 等写命令 `onSettled` 中调用 `invalidateProjectReads()` 精准失效；
   - 在 `omp-discovery/index.ts` 的 `discoverAll()` 内构造单次调用周期共享的 `DiscoveryScanContext`，缓存 `findRepoRoot`、`listOmpPluginRoots`、`listClaudePluginRoots`、`listSettingsExtensionRoots` 的 Promise（将各 2～3 次重复目录扫描降为 1 次），并将 `discoverPlugins()` 遍历 `claudeRoots` 的串行 `for...of` 改为有界并发（如并发度 6）且复用同路径 `plugin.json` 读取结果。
2. **`packages/host-client-api/src/runtime-model-snapshot.ts` & `facade/models.ts`**：
   - 在 `RuntimeModelSnapshotReads.#attempt()` 中，将同 `(target.owner, target.sessionId)` 的并发请求合并前置，并在发起第 0 页 `models.available.read` 的**同一时刻并行启动 `loadConfig()`**（消除第 0 页网络/IPC 往返与本地读盘的串行等待）；若 `loadConfig()` 在最后一次 `models.available.read` 请求发出**之前**已完成，则无需再发尾端重传第 0 页的 fence 请求；**保留 `finally { await release(); }` 以满足租约同步归零契约**；
   - 在 `ModelsFacade.#queryModels()` 中，当尚无已连接会话且无同工作区可借用常驻会话时，不阻塞死等 30s `#ensureModelRuntime()`：若后台正在连接或尚未启动，立即返回本地 `service.get()` 配置（`availability: { status: "unverified" }`），待 Runtime 连接就绪事件到达后由前端监听自动触发一次静默重验补齐 `verified` 模型列表。
3. **切断只读 Workbench 命令引发的顶层 `App.tsx` 重绘与冗余快照保存（`apps/desktop/src/session-commands.ts` / `apps/renderer/src/shellMemory.ts` / `packages/client/src/reducer.ts`）**：
   - 在 P2 迁移协议前，先行对纯读命令（`WORKBENCH_READ_KINDS` 与 `runtime.settings.get`）止血：`shellMemory.ts` 的 `shouldRecordShellEvent` / `clientShellChanged` 忽略不改变壳层状态与会话列表的纯读命令 `accepted`/`receipt` 事件，避免每次只读查询或 3 秒轮询触发顶层 `TargetApp` 两轮全树重渲染。

---

### 阶段 P2：Runtime 只读通道规整与快照管线升级（预计 2–3 人日）

> **边界**：触及 `omp-patch/overlay/` 与 `packages/studio-protocol` / `packages/client-contract`；必须执行 `omp:patches:regen`、同步协议镜像并通过 capability 门控兼容旧版远端 Runtime。

1. **规整 `StudioModelRosterService` 与 `StudioModelAvailableSnapshots`**（`omp-patch/overlay/packages/coding-agent/src/studio/services/model-roster-service.ts`、`model-available-snapshots.ts`）：
   - **隔离在线网络阻塞**：常规 `models.available.read` 只执行轻量本地凭据轮询（`credentials.poll()`）与离线静态配置 mtime 检查，**不再触发 `refreshIfStale()` 中 2 小时 TTL 的 `"online-if-uncached"` 远程网络拉取**（远程在线发现仅由后台非阻塞任务或用户显式点击刷新触发 `models.available.refresh` 执行）；
   - **分页游标快速路径**：携带 `operation.cursor` 时仅校验当前内存代次 `scope` 是否与快照一致，不再每页重复跑 `hydrateCredentialScopedModelCaches()` 与磁盘检查；支持 `limit: 0` 轻量代次复核，彻底淘汰尾端重传 200 条模型的做法；
   - **去除双重 JSON 编解码**：`StudioModelAvailableSnapshots` 直接存储不可变投影对象数组与估算字节偏移，省去建快照时最多 10,000 次 `JSON.stringify` 与分页时逐条 `JSON.parse`。
2. **高频只读接口迁入 `RUNTIME_VIEW_QUERIES` 并补齐免 `commitStateChange()` 白名单**（`bridge-dispatcher.ts`、`runtime-views-protocol.ts`、`facade/runtime.ts`）：
   - 将全部 `WORKBENCH_READ_KINDS` 与 `runtime.settings.get` 加入 `bridge-dispatcher.ts:401-412` 免 `commitStateChange()` 名单，立即省去每次旧路径读取的快照克隆与 `JSON.stringify` 比对；
   - 新增能力标识（如 `runtime.views.workbenchRead`），将高频只读接口——优先包括 **`runtime.settings.get`**（彻底解除 `#dispatchQueue` 串行排队与流式期间的 `session-exclusive` 阻塞）、**`settings.registry.read`**（支持可选 `tab` 参数在 `StudioSettingsRegistryService.read(tab)` 中**先过滤定义再构造条目**，并将每项 `structuredClone` 精简至按需克隆）、**`accounts.status` / `accounts.status.details`**、**`session.speed.get` / `session.warming.get`**、**`models.presets.list`**、**`search.credentials.list`** 纳入 `RUNTIME_VIEW_QUERIES`：
     - 新版 Runtime 下前端/Facade 自动走 `client.query(...)` 并发直达，零账本写入、零双回执、零 Desktop 全量快照夹带；
     - 连接未声明该能力的旧版远端/SSH Runtime 时，Facade 自动降级走原有 `client.command(...)` 路径。

---

## 5. 基线打点规程、验证门禁与完工验收清单

### 5.1 施工前基线采集（开工必做）

在修改业务代码前，先在打包预览态（或生产构建 `npm run preview`）下用 Chromium DevTools Performance 录制以下两条标准操作链路各 3 次取中位数，填入 PR 描述作为前后验收对照：

1. **链路 A（冷进与二次重进）**：`工作台 → 点击模型配置页（等列表可交互）→ 切回工作台 → 再次点击模型配置页`
2. **链路 B（跨二级页切换）**：`模型配置页 → 能力中心 → 设置页 → 统计页`

记录 5 项核心指标：
- ① 点击导航到目标页首帧内容可见耗时（First Contentful Commit / Paint，ms）；
- ② 首进 `ModelConfigPage` 动态加载的 JS 总体积（KB，核对 `dist/assets/` 静态 import 链）；
- ③ 单次进入 `ModelConfigPage` 触发的跨进程 query / command 总次数；
- ④ `models.get` 端到端耗时（本地工作区 & 若有条件测 SSH 工作区，ms）；
- ⑤ 页面打开后 5 秒内渲染进程主线程 `> 50ms` Long Task 次数与最长单帧阻塞时长（ms）。

### 5.2 分阶段验证命令（统一经 `.tools/build-cache/run.cjs` 执行）

> **注意**：`ModelConfigPage.test.tsx`、`CapabilitiesPage.test.tsx`、`SettingsPage.test.tsx`、`SettingsRegistry.test.tsx`、`i18n.test.ts` 不在默认 `CORE_RENDERER_SUITES` 核心名单内，运行 `--only renderer` 时**必须显式带上 `--suite` 参数**才会被执行！

```powershell
# 1. 快速静态规则与全量增量编译检查（架构边界 + AppSelect 规则 + 动效规则 + TS 编译）
node .tools/build-cache/run.cjs npm run check -- --fast

# 2. Host 适配器、快照与共享读取定向回归（P0-H / P1-H 必跑）
node .tools/build-cache/run.cjs node scripts/check.mjs --only host-client-api --suite omp-models-adapter --suite models-yml-roundtrip --suite model-adaptation --suite runtime-model-snapshot --suite omp-mcp-adapter --suite omp-discovery --suite omp-agent-definitions-adapter --suite omp-usage-adapter --suite shared-reads --suite facade-history

# 3. Desktop 命令分发回归（P1-H 改动 session-commands.ts 时必跑）
node .tools/build-cache/run.cjs node scripts/check.mjs --only desktop --suite session-commands --suite runtime-session

# 4. Renderer 二级页面、模型子面板、缓存与多语言定向回归（P0-R / P1-R 必跑）
node .tools/build-cache/run.cjs node scripts/check.mjs --only renderer --suite ModelConfigPage --suite SubagentsPanel --suite WebSearchPanel --suite ComposerModelPicker --suite ModelCompactionPane --suite ModelSystemTemplates --suite AccountStatusPane --suite SessionOptionsPane --suite providerIcon --suite CapabilitiesPage --suite shellModelLoader --suite SettingsPage --suite SettingsRegistry --suite HistoryPage --suite StatisticsPage --suite DeferredPanel --suite NavRail --suite projectReads --suite i18n

# 5. Renderer 默认核心套件与生产包构建核验（验证 codemirror 已从 ModelConfigPage 静态 import 头解耦）
node .tools/build-cache/run.cjs npm run check -- --only renderer
node .tools/build-cache/run.cjs npm run check -- --only production

# 6. P2 阶段触碰 omp-patch/overlay 时的必跑专项门禁
npm run omp:patches:regen
npm run omp:verify:patches
node .tools/build-cache/run.cjs npm run test:tooling
node .tools/build-cache/run.cjs npm run check -- --production
```

### 5.3 手工交互与边界验收清单（合入前逐项打勾）

- [ ] **供应商页首进与切回**：首次进入不再加载 `codemirror-*.js`（直到点开 YAML 编辑器/模板编辑/子代理源码时才按需加载）；切回工作台再重进供应商页首帧立显上次列表、无白屏占位闪烁，后台重验完成后编辑任意供应商保存不报 `contentHash` 冲突。
- [ ] **角色与凭据局部刷新**：在供应商页修改 Judge 临时凭据或保存压缩模型后，角色选择器可用模型列表正常即时刷新。
- [ ] **折叠与展开交互**：默认折叠态下 DOM 中不存在 `.pm-row` 模型行节点；点击展开/收起流畅，供应商网站图标加载期间不触发整页重渲染。
- [ ] **能力中心与设置页**：能力中心切换 `local / learned / registry` 不再重发 `mcp.get` 与 `commands.getManifest`；设置页搜索框连续输入流畅无卡顿；账户页签停留期间不再每 3 秒触发顶层 `App` 全树重绘。
- [ ] **预览模式与实时多语言（`zh → en → zh`）**：打开右上角「预览」开关及 `?preview=1&marks=off` 模式下各页签演示数据正常加载、无报错；在已打开的供应商页、能力中心、设置页内执行 `zh → en → zh` 切换，文案与缓存即时随语言更新，草稿与展开状态不丢失。
