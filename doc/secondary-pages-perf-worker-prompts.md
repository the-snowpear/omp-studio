# OMP Studio 二级页面加载性能与架构升级 · 单工作树端到端执行提示词

配套架构与规格文档：[`doc/secondary-pages-perf-plan.md`](./secondary-pages-perf-plan.md)

适用方式：在当前工作树或独立开发分支中交给一名 GPT 执行 Agent，**单阶段一气呵成跑完全部 P0 + P1 + P2**（内部按里程碑做干净的阶段 Git 提交，每步过门禁绿灯，不在中途停下等待人工确认）。

---

## 可直接复制给 GPT 的启动提示词

```markdown
你将在当前工作树中，单轮一气呵成、端到端完成 OMP Studio 二级页面（重点是供应商/模型配置页 `ModelConfigPage`，并收口能力中心 `CapabilitiesPage`、设置页 `SettingsPage`、历史页 `HistoryPage`、统计页 `StatisticsPage`）的加载性能治理与靶向分层架构升级（完整交付 P0 + P1 + P2 全部内容，不要只做一半或中途停下询问是否继续）。

动手写代码前，先完整阅读以下文档建立全局上下文：
1. `AGENTS.md`（架构边界、单处校验、国际化规范、预览/真实模式互斥、动效门禁、`omp-patch` 工作流，以及 `.tools/build-cache/run.cjs` 用法）
2. `doc/secondary-pages-perf-plan.md`（经源码逐行校准后的完整四层根因、P0/P1/P2 任务清单、防回归约束与门禁命令——以此文档为唯一权威规格）
3. `doc/feature-index.md`（功能 → 文件精确路由表）
4. `docs/localization.md`（双语文案与实时语言切换隔离要求）

---

### 一、产品与工程北极星目标（必须全部兑现）

实现细节可按你的最佳工程判断微调，但以下 6 项硬指标必须 100% 达成：
1. **首进拆包减重**：首次进入 `ModelConfigPage` 默认「供应商」列表页时，彻底剥离 `codemirror-*.js`（~968 KB）及隐藏子页签/预览 Fixture 的顶层静态依赖；仅在真正点开 YAML/模板/子代理源码编辑器或切换到对应页签时按需动态加载。`SettingsPage` 同样剥离非首屏分组、旧版兼容行与预览 Fixture 的顶层静态导入。
2. **二次进入 0ms 立显（有界 SWR）且不破乐观锁**：复用并扩展 `apps/renderer/src/conversationWorkspace/projectReads.ts` 的 `ConnectionReads.metadata`（128 项 / 16 MiB 有界缓存，按 `workspaceId + authorityEpoch + sessionId + locale` 严格隔离），使 `ModelConfigPage`、`CapabilitiesPage`、`HistoryPage` 切走重进时首帧同步立显上次有效快照（告别白屏与「正在读取本机配置」闪烁），同时后台静默重验刷新最新 `contentHash` 与权威 `availableModels`；对应写命令完成时精准失效。
3. **导航零串行空窗**：为 `DeferredPanel.tsx` 的 `lazyPanel` 增加幂等 `.preload()` 并在 `NavRail` / `SecondaryPage` 的 `onPointerDown` / `onFocus` 预热；点击路由瞬间早于 `PAGE_EXIT_MS`（120ms）并行启动目标页 Chunk 加载与核心只读数据预取。
4. **渲染按需化与零根重绘风暴**：
   - `ModelConfigPage` 全部 6 个页签（含 `mcPanelPresets`）改为 `visited` 按需挂载，隐藏面板严禁自动发请求；
   - 折叠供应商（`!open`）不渲染 `.pm-row` 模型行与 15-Hook `<RoleAssignControl>`（单供应商模型数 > 80 展开时做分批或虚拟化）；
   - `RoleModelPicker` 稳定 `groups` 引用并在闭合态（`!open`）跳过过滤与二次扁平化；
   - `useProviderIcons()` 下沉至图标叶子组件 + `localStorage` 防抖合并写入，使图标异步返回触发的 `ModelConfigPage` 根重绘降为 **0 次**；`updatePricingClock` 仅在存在分时计价模型且可见时启用。
5. **Host 磁盘/SQLite/发现链路去重加速**：
   - `models-yml.ts` & `omp-models-adapter.ts`：单趟 `parseDocument` 兼顾解析与脱敏、按文件 `(path, mtimeMs, size)` 缓存 YAML 解析与 `contentHash`、项目 `config.yml` 复用 `parsedOverride`、`resolvePaths` 并发探测、`readAuthData` 改单条 SQL（缺列时 `catch` 回退）并按 `agent.db(-wal/-shm)` stat 缓存、`withRuntimeModels` 改 `Map` 降为 `O(P + M)`、`createModelOriginStore` 补 `mtimeMs` 缓存；
   - `WorkspaceFacade` 将 `mcp.get` 与 `agents.definitions.get` 接入 `#sharedProjectRead`（30s TTL + 并发合并 + 写命令 `onSettled` 失效）；`omp-discovery/index.ts` 单次 `discoverAll()` 共享插件根/仓库根扫描并将 `claudeRoots` 改为有界并发；
   - `RuntimeModelSnapshotReads` 前置同代并发合并，让 `loadConfig()` 与首帧 `models.available.read` 并行启动，且在未连接 Runtime 时不死等 30s `#ensureModelRuntime()`（先返本地 `unverified` 配置，连上后后台重验）。
6. **Runtime 只读通道彻底规整（P2 含 overlay + 旧端兼容）**：
   - `StudioModelRosterService.available()` 隔离 2h TTL 的 `"online-if-uncached"` 远程网络阻塞（常规进页只走轻量本地凭据轮询与离线缓存，在线拉取仅限显式刷新），`operation.cursor` 走轻量代次核对快路径并支持 `limit: 0` 代次复核（淘汰尾端重传 200 条模型），`StudioModelAvailableSnapshots` 去除最多 10,000 次逐条 `JSON.stringify`/`JSON.parse` 往返；
   - `bridge-dispatcher.ts` 补齐 `WORKBENCH_READ_KINDS` 与 `runtime.settings.get` 免 `commitStateChange()` 白名单；切断 `shellMemory.ts` 中纯读命令触发的顶层 `App.tsx` 双重绘；并通过新增 capability 门控将高频只读命令（`runtime.settings.get`、`settings.registry.read`［支持先按 `tab` 过滤再构造条目并精简 `structuredClone`］、`accounts.status(.details)`、`session.speed.get`、`session.warming.get`、`models.presets.list`、`search.credentials.list`）升格进 `RUNTIME_VIEW_QUERIES` 走 `client.query()` 直达，连接未声明新能力的旧版远端/SSH Runtime 时自动回退旧 `client.command()`。

---

### 二、推荐推进顺序（单轮连续执行，分 4 个里程碑提交并逐级过门禁）

请在同一工作树内按以下里程碑顺序连续推进，每完成一个里程碑跑通对应验证切片并做一个清晰的原位 Git commit（**严禁使用 `git add -A`**，只暂存你本次修改的跟踪/新增源码文件，保留工作区已有的未跟踪文档与目录不动）：

1. **M1（对应方案 P0）· 零协议止血与 Host 磁盘热路径去重**
   - 完成 `ModelConfigPage`、`SubagentsPanel`、`RoleControls`、`ModelCompactionPane`、`providerIconStore`、`CapabilitiesPage`、`SettingsPage`、`StatisticsPage` 的前端去重与按需建树；
   - 完成 `models-yml.ts`、`omp-models-adapter.ts`、`model-adaptation.ts` 的单趟 YAML 解析、文件 `(mtimeMs, size)` 缓存、单条 SQLite 凭据查询缓存与 `O(P + M)` 聚合；
   - 跑通 `host-client-api` 与 `renderer` 定向回归后提交 M1。
2. **M2（对应方案 P1）· `ConnectionReads` SWR 首屏缓存、导航预热、动态拆包与顶层重绘切断**
   - 完成 `projectReads.ts` 二级页 SWR 接入与写命令失效补齐；
   - 完成 `DeferredPanel` `.preload()`、路由跳转并行预载与 `ModelConfigPage` / `SettingsPage` 动态拆包（运行 `--only production` 核实生成的 `dist/assets/ModelConfigPage-*.js` 头部不再静态 `import` `codemirror-*.js`）；
   - 完成 `WorkspaceFacade`（`mcp.get` / `agents.definitions.get` 缓存）、`omp-discovery/index.ts` 共享扫描上下文、`RuntimeModelSnapshotReads` 并行化、`ModelsFacade` 非阻塞先返本地配置，以及 `shellMemory.ts` 纯读命令免顶层重绘；
   - 跑通 `host-client-api`、`desktop`、`renderer` 与 `production` 门禁后提交 M2。
3. **M3（对应方案 P2）· Runtime 只读通道升格与模型快照管线升级**
   - 修改 `packages/studio-protocol/src/contracts/*` 与 `packages/client-contract/src/*` 后，先运行 `node scripts/sync-studio-protocol.mjs` 同步契约镜像；
   - 严格按 `AGENTS.md` 与 `omp-patch/README.md` 规程操作 Runtime：先运行 `npm run omp:overlay:apply`，在 `omp-patch/vendor/oh-my-pi` 工作区内修改 `packages/coding-agent/src/studio/**`（`model-roster-service.ts`、`model-available-snapshots.ts`、`bridge-dispatcher.ts`、`runtime-views-protocol.ts`、`settings-registry-service.ts` 等）并补齐/更新对应 `studio-*` 测试，随后执行 `npm run omp:patches:regen` 回收至 `omp-patch/overlay/` 并更新 `series.json`；
   - 完成 Host `facade/runtime.ts` 与前端调用点的 capability 门控对接（新 Runtime 走 `query`，旧端自动回退 `command`）；
   - 运行 `npm run omp:verify:patches`（注意该脚本校验完会在 `finally` 还原 `vendor/oh-my-pi` 使子模块保持干净，**绝不要提交 `omp-patch/vendor/oh-my-pi` 子模块变更**）后提交 M3。
4. **M4 · 全量终验与构建产物核查**
   - 依次跑通全套静态规则、定向套件、`npm run test:tooling` 与 `npm run check -- --production`，输出完整改动与验证报告。

---

### 三、已查明的 5 个隐蔽深坑（务必严格照做，避免返工）

1. **`loadRuntimeModels()` 不可无脑裸删**：
   - 仅当 `data?.availability?.status === "verified"` 时跳过 `loadRuntimeModels()`，保留 `status === "unverified"` 时的按需兜底（兼容旧远端 Runtime）；
   - 必须把 `ModelConfigPage.tsx` 中传给 `RuntimeCredentials` 和 `ModelCompactionPane` 的 `refreshRoleModels` 改为调用 `refresh()`；
   - **切勿删除** `apps/renderer/src/models/runtimeModels.ts`（`JudgeModelPane.tsx` 仍在独立引用）。
2. **严禁破坏 `runtime-model-snapshot.test.ts` 的两条核心契约**：
   - 不要让 `ModelsFacade.#queryModels()` 对连续 `models.get` 直接返回 30s 静态旧对象（单测 `L79-101, L415-428` 显式断言无 Runtime / 外部变更时连续 `models.get` 实时重读且不掩盖 `contentHash`），Host 侧必须靠基于文件 `(mtimeMs, size)` 的解析缓存提速，秒开首屏交给 Renderer `ConnectionReads` SWR；
   - 不要把 `RuntimeModelSnapshotReads` 的 `finally { await release(); }` 改成悬空异步 fire-and-forget（单测 `L76, L98` 断言 `reads.read()` resolve 时 `runtime.leases.size === 0`）。
3. **剥离 `codemirror` 必须三处静态链路同时切断**：
   - ① `ModelConfigPage.tsx` 顶层不要从 `./structured-editor`（`index.ts` barrel）引 YAML 函数，改为直接从 `./structured-editor/parse` 导入，并将 `StructuredEditor` 改为按需懒加载；
   - ② `ModelSystemTemplates.tsx`（内部引用的 `CapabilityEditor`）与 ③ `SubagentsPanel.tsx` 内部也静态导入了 `StructuredEditor`，必须同步拆为懒加载，否则 `codemirror` chunk 仍会留在静态依赖图中。
4. **严守预览模式、多语言与动效门禁**：
   - 保持 `PREVIEW_MODE_SWITCH_ENABLED` 原值不改；动态加载预览 Fixture 时兼容右上角「预览」开关与 `?preview=1&marks=off`；
   - 任何新增/修改的用户可见文案同次补齐中英文，通过 `useI18n()` 响应 `zh → en → zh` 实时切换；缓存键必须含 `locale`；
   - CSS 严禁字面时长、裸曲线或 `transition: all`（必过 `check-renderer-motion.mjs`），单选控件用 `AppSelect`（必过 `check-renderer-selects.mjs`）。
5. **所有构建与测试命令优先经 `.tools/build-cache/run.cjs` 执行**（若当前目录存在 `.tools/build-cache/run.cjs`），避免写满 C 盘临时目录。

---

### 四、终验必跑门禁命令（全部绿灯才算完工）

```powershell
# 1. 协议镜像、架构约束、选择器规则、动效规则与全量编译
node .tools/build-cache/run.cjs npm run check -- --fast

# 2. Host 适配器、模型快照与发现链路全套定向回归
node .tools/build-cache/run.cjs node scripts/check.mjs --only host-client-api --suite omp-models-adapter --suite models-yml-roundtrip --suite model-adaptation --suite runtime-model-snapshot --suite omp-mcp-adapter --suite omp-discovery --suite omp-agent-definitions-adapter --suite omp-usage-adapter --suite shared-reads --suite facade-history

# 3. Desktop 命令与会话回归
node .tools/build-cache/run.cjs node scripts/check.mjs --only desktop --suite session-commands --suite runtime-session

# 4. Renderer 二级页面、子面板、SWR 缓存与多语言全套定向回归（不在默认核心名单内，必须带 --suite）
node .tools/build-cache/run.cjs node scripts/check.mjs --only renderer --suite ModelConfigPage --suite SubagentsPanel --suite WebSearchPanel --suite ComposerModelPicker --suite ModelCompactionPane --suite ModelSystemTemplates --suite AccountStatusPane --suite SessionOptionsPane --suite providerIcon --suite CapabilitiesPage --suite shellModelLoader --suite SettingsPage --suite SettingsRegistry --suite HistoryPage --suite StatisticsPage --suite DeferredPanel --suite NavRail --suite projectReads --suite i18n

# 5. Runtime 补丁重放验证、工具链门禁与完整生产包门禁
npm run omp:verify:patches
node .tools/build-cache/run.cjs npm run test:tooling
node .tools/build-cache/run.cjs npm run check -- --production
```

完工后请给出简明交付报告：
1. M1～M4 各里程碑 commit 摘要与关键改动文件；
2. 构建产物 `apps/renderer/dist/assets/ModelConfigPage-*.js` 拆包前后的体积与顶层静态依赖对比；
3. 上述全部门禁命令的实跑通过结果，以及旧版 Runtime 回退与 `zh → en → zh` 切换的验证情况。
```
