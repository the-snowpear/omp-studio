# OMP Studio v19.5.0 双 Worker 执行提示词与协同操作手册

本文档配套：
- 产品需求：[`doc/omp-19.5.0-adaptation-prd.md`](./omp-19.5.0-adaptation-prd.md)
- 技术方案与执行计划：[`doc/omp-19.5.0-execution-plan.md`](./omp-19.5.0-execution-plan.md)
- 后端 Phase 1 真实契约台账：[`doc/omp-19.5.0-contract-ledger.md`](./omp-19.5.0-contract-ledger.md)

---

## 0. 当前远端分支与云端协同拓扑（已同步至 `origin`）

后端 Worker（GPT Astra）已在本地完成 **Phase 1（B0 → B5 全量后端、上游 `v19.5.0` `a5f826f1` / `19.5.0-studio.5`、全部权威契约、补丁重放 1,624 项与 Desktop 1,114 项全绿）**，并已连同本轮 4 份文档一起推送至远端：

- **`origin/feat/omp-19.5.0-backend`**：完整后端 Phase 1 代码 + 4 份 `doc/omp-19.5.0-*.md` 文档（零修改 `apps/renderer/**`）。
- **`origin/feat/omp-19.5.0-frontend`**：直接切自 `origin/feat/omp-19.5.0-backend` 同提交，供**云端前端 Worker（Claude Opus）直接拉取执行**。
- **`origin/main`**：保持完全洁净未改动。

> **云端直连优势**：因为 `origin/feat/omp-19.5.0-frontend` 已经自带完整的真实 `v19.5.0` `@omp-studio/studio-protocol`、`@omp-studio/client-contract`、`@omp-studio/client`、`catalog/model-catalog-v1.json` 与 `doc/omp-19.5.0-contract-ledger.md`，云端 Claude Opus **无需编写任何 `v19.4.3` 临时垫片**，直接 100% 强类型对接真实后端契约即可；完成后仅推送到 `origin/feat/omp-19.5.0-frontend`，本地 GPT Astra 执行 `git fetch origin && git merge origin/feat/omp-19.5.0-frontend` 即可零冲突进入 Phase 2 联调与终验。

---

## 1. 给云端前端 Worker（Claude Opus）的提示词

> **使用方式**：在云端 Claude Opus 会话中将仓库分支选为 **`feat/omp-19.5.0-frontend`**（从 `origin/feat/omp-19.5.0-frontend` 拉取），**直接粘贴下方完整代码块**即可一口气做到底并推送回 `origin/feat/omp-19.5.0-frontend`。

```markdown
你正在担任 OMP Studio 上游 `v19.5.0` 全量适配的 **前端主程（Frontend Worker，云端独立执行）**。
后端 Worker（GPT Astra）已经完成全部 Phase 1 后端实现（上游 `v19.5.0` / `19.5.0-studio.5`、权威协议契约、Client Reducer、Host/Facade、Desktop 主进程与模型目录），并已推送到当前分支的基线。你当前所在分支 `feat/omp-19.5.0-frontend` 已经包含完整的真实 `v19.5.0` 后端契约与全部文档，且 `apps/renderer/**` 尚未改动。

你的任务是：**在当前分支 `feat/omp-19.5.0-frontend` 上一口气完成全部 5 个模块的前端适配、Preview、`marks=off`、中英文双语、窄窗适配、单元测试与 `?surface=195` 开发验收页，写好交付清单并推送回 `origin/feat/omp-19.5.0-frontend`**，供本地后端总编排（GPT Astra）合并后执行 Phase 2 联调、Canary 探针与 Chromium 终验。

---

### 一、必读上下文（动手前先全部读完）
1. `AGENTS.md`（架构红线、国际化规范、预览模式与 Mock 规则、动效规则、验证命令）
2. `doc/omp-19.5.0-adaptation-prd.md`（全 5 大模块产品与交互规格、信息密度规则、9 项验收场景）
3. `doc/omp-19.5.0-contract-ledger.md`（**最关键！** 后端已落地的精确字段、线格式、设置增删清单、能力门控与细微差异，如 `work-tape.ts`、`ExtensionConfigLayer` 含 `"overlay"`、`SessionRewindTargetOptions.granularity: "assistantText"`、可选 `maxAttempts?`、`pricingStatus` 枚举、根级 `fallbackImageCountBudget`、`conversation.tool.updated.images`、`ConversationCompactionItem.nativeMethod` 等）
4. `doc/omp-19.5.0-execution-plan.md`（总体架构、模块前端落点表 §3 与里程碑 F0→F6）
5. `doc/feature-index.md`（Renderer 功能 → 现有文件精确地图）
6. `apps/renderer/src/styles/motion.css` 头部注释（动效配方与 token 规范）

---

### 二、云端环境初始化（先执行）
1. 确认当前分支为 `feat/omp-19.5.0-frontend` 且与 `origin/feat/omp-19.5.0-frontend` 同步（如不在该分支则先 `git fetch origin && git checkout -B feat/omp-19.5.0-frontend origin/feat/omp-19.5.0-frontend`）。
2. 如尚未安装依赖，执行 `npm ci`（如环境无外网但已预装 `node_modules` 则直接复用）。
3. 编译 workspace 包以便 Renderer 直接获得真实 `v19.5.0` 类型声明：`npm run build:packages`（或通过 `npm run check -- --only renderer --fast` 自动编译依赖闭包）。
4. 检查 `omp-patch/vendor/oh-my-pi/packages/coding-agent/src` 是否存在（Vite / Vitest 打包需要解析 `@omp-vendor/auto-graph`、`@omp-vendor/svg-source`、`@omp-vendor/secrets-detect`、`@oh-my-pi/pi-tui/html-form/*`）：
   - 若子模块为空，尝试 `git submodule update --init --depth 1 omp-patch/vendor/oh-my-pi`（若失败改试不带 `--depth 1`），随后运行 `npm run omp:overlay:apply`（纯 Node+Git，无需 Bun/Rust）。
   - **绝不向 git 暂存或提交 `omp-patch/vendor/oh-my-pi` 的任何变动**。
   - 若云端沙箱网络受限无法拉取外部子模块，继续用 `.d.ts` 完成全部 TS 编译与非 vendor 测试，并在交付文档中如实标注，留给本地 Phase 2 补跑完整 Vite 打包。

---

### 三、严格边界与架构铁律（必须 100% 遵守）

#### 1. 零冲突写区墙与推送纪律
- **只允许修改与提交**：`apps/renderer/**` 与 `doc/omp-19.5.0-frontend-delivery.md`。
- **绝对禁止修改**：`packages/**`、`apps/desktop/**`、`omp-patch/**`、`scripts/**`、`catalog/**`、`doc/omp-19.5.0-contract-ledger.md`、根目录 `package.json`。
- **绝对禁止**：修改 `PREVIEW_MODE_SWITCH_ENABLED`（必须保持 `false`）、另造第二套预览开关、在 `apps/renderer/src/settings/` 下建 `runtime\d+` 版本命名文件、相对导入 `omp-patch/vendor/` TS 文件、导入 Node 内置模块或 `electron`。
- **Git 推送纪律**：仅允许提交并推送 **`origin/feat/omp-19.5.0-frontend`**（`git push origin feat/omp-19.5.0-frontend`）；**严禁推送 `main`、严禁推送任何 Tag、严禁强推（`--force`）**。

#### 2. 直连真实契约 + 统一旧端降级门控
- **零垫片直连**：所有新类型与新操作直接从 `@omp-studio/studio-protocol`、`@omp-studio/client-contract`、`@omp-studio/client` 导入，严格以仓库里已落地的 TypeScript 类型定义和 `doc/omp-19.5.0-contract-ledger.md` 为准（不要猜测字段名，直接读 `packages/studio-protocol/src/contracts/*.ts`、`packages/client-contract/src/{operations,read-models}.ts`、`packages/client/src/reducer.ts`）。
- 桌面目录选择器 `window.ompStudioChrome.pickDirectory()` 已在 `apps/desktop/src/chrome-api.ts` 落地，若 `apps/renderer` 侧类型声明尚未包含它，在 `apps/renderer/src/` 对应声明文件中补齐可选签名 `pickDirectory?: () => Promise<string | undefined>`，Web 端回退路径输入弹窗。
- 建立集中的能力探测辅助模块（如 `apps/renderer/src/client/runtimeCapabilities.ts`），基于 `capabilityManifest` 优雅降级 `< v19.5.0` 远端 Runtime：不支持的新入口自动隐藏或回退既有行为；主动访问的新标签/入口（如导入面板 Antigravity 项、诊断中心 Perf 标签）展示单行温和提示“需要远端 Runtime 升级至 `v19.5.0` 及以上版本”，严禁白屏、报错弹窗或无响应按钮。

#### 3. 门禁与设计质感铁律
- **视觉与交互风格**：严格延续 OMP Studio 既有视觉语言、CSS tokens、窗口色调（`windowTint`）、阅读列宽与克制信息密度——禁止花哨渐变或模板化“AI 味”组件。
- **单选控件**：普通单选一律用 `AppSelect`，禁止裸 `<select>`（必须过 `npm run check:selects`）。
- **动效系统**：严格使用 `styles/tokens.css` 变量、`styles/motion.css` 配方与 `src/motion.ts` 的 `motionReduced()`；组件 CSS 中禁止字面时长、裸 `ease*`/`cubic-bezier()`、`transition: all`、`@media (prefers-reduced-motion)`（必须过 `npm run check:motion`）。
- **真实 / 预览 / 无标记三态互斥**：
  - 真实模式绝不偷偷回退 mock，缺数据/旧 Runtime 时诚实空态或降级提示。
  - Preview 模式用逼真静态 fixture 覆盖全部 5 大模块新表面，演示按钮只改本地 UI 状态，绝不调 Host。
  - `?marks=off` 时隐藏全部演示徽章、演示提示和演示 toast，按真实产品形态呈现。
- **双语国际化与状态保持**：
  - 所有新增用户可见文案、tooltip（用 `[data-tip]`）、ARIA、空态、错误、禁用/锁定原因、图表标题必须同时写入 `apps/renderer/src/i18n/locales/zh.ts` 与 `en.ts`，组件通过 `useI18n()` 读取，绝不在模块顶层用 `isZh()` 写死。
  - 同一已挂载页面执行 `zh → en → zh` 切换时，草稿、图片芯片身份、秘密芯片、表单选择、打开的对话框/搜索词不得丢失或重置。
- **信息密度与窄窗保护（`760×900`）**：所有新增与升级界面在 `760×900` 英文下零横向溢出（`scrollWidth <= innerWidth`），主要操作可见可达。

---

### 四、全量功能交付清单（按 F0 → F6 顺序一口气做到底）

请逐项核对 `doc/omp-19.5.0-adaptation-prd.md`、`doc/omp-19.5.0-contract-ledger.md` 与 `doc/omp-19.5.0-execution-plan.md` §3，**不得遗漏任何子项**：

1. **F0：能力探测辅助、Chrome 类型补齐与 Dock 注册**
   - 核读 `packages/studio-protocol/src/contracts/` 与 `packages/client-contract/src/{operations,read-models}.ts` 确认全部真实类型签名。
   - 创建 `apps/renderer/src/client/runtimeCapabilities.ts` 统一处理 `< v19.5.0` 能力探测与降级文案。
   - 在 `dock/types.ts`、`dock/DockContext.tsx`、`panels/registry.ts` 注册固定面板 `"request-debug"` 与多实例面板族 `TanPanelId = "tan-view:${string}"`（完整接入 `isInstancePanelId`、`isSessionWindowPanel`、`withPinnedInstances`、`DockLayout.tanViews`、`tan-open`/`tan-close`）。

2. **F1：模块一（破坏性变更与默认策略）**
   - **`@mcp:` → `@int:` 与按会话启用能力**：更新 `mentionScopes.ts`、`MentionMenu.tsx`、`ChipComposer.tsx`、`richTextAdapter.ts`、`UserMessageBody.tsx`；输入 `@mcp:` 展示“已更名为 `@int:`”软引导并支持一键/Enter 转换；`@browser`/`@computer`/`@int:<name>` 在输入框与已发送消息中以清晰能力胶囊呈现；发送后**不强制弹出**浏览器/电脑面板；升级 `AppTopbar.tsx` 浏览器状态槽位为紧凑统一的 `SessionCapabilitiesBar`（消费 `snapshot.sessionCapabilities`，多项启用自动聚合为组合胶囊/下拉菜单，一键打开或聚焦对应 Dock 面板，不挤占顶栏标题与按钮）。
   - **后台作业与托盘语义**：从 `settings/registry/*`、`settings/catalog.ts` 等彻底清理 7 项废弃项（`async.enabled`、`bash.autoBackground.*`、`eval.autoBackground.*`、`bash.reapBackground`、`encourageEdits` 及 Carry Foreign Reasoning），并补齐 `contract-ledger.md` 所列 18 项新设置文案与默认值（`edit.mode` → `sloppy`、`compaction.idleEnabled` / `providers.anthropic.cacheKeepalive` 默认开、`treeFilterMode` → `branches`）；在主对话 `ActivityLine` 下方新增 `ConversationBackgroundJobStrip.tsx`（展示作业名、最新一行 `latestLine`、实时耗时；默认最多 3 条 + “展开全部 / 查看全部 N 个作业”；左键打开/聚焦 `Background Tasks` 并定位；右键上下文菜单：查看详情 / 取消作业）；升级 `BackgroundTasksPanel.tsx` 与 `JobInspector.tsx` 支持跟随重定向文件/管道输出（`jobs.inspect` 省略 `streamId` 为 Follow live，`out` 钉住主输出，其余 ID 钉住对应管道/文件）；`SpillLink.tsx` / `markdown.tsx` 识别并链接 `proc://`；改造 `notifications/{activityStore,useActivityCoordinator,ActivityCenter}.ts(x)` 与 `Titlebar.tsx`，使顶栏与同步给托盘的计数**仅统计主代理与运行中子代理，不再混入普通后台 Shell 作业**。
   - **压缩冷态、缓存保活与扩展分层**：对话压缩分隔行明确展示压缩方式（`nativeMethod` / `method`，如 Spotlight / Shake）及冷恢复压缩**雪花图标 / `[cold]` 标识**；`PromptCachePanel.tsx` 缺省按 5 分钟 TTL 计算转冷，保活（`keepaliveActive`）期间如实显示热态不误报过期；在 `CapabilitiesPage.tsx` 新增「扩展（Extensions）」标签页，对接 `extensions.layers.get`（传 `scope`）与 `extensions.layers.set`，支持全局/项目层切换，受他层（含 `global`/`project`/`overlay`/`env`/`policy`）覆盖锁定的开关必须置灰并带锁标、明确说明覆盖层与调整方法，严禁静默无响应。

3. **F2：模块二（对话流与 Composer 体验增强）**
   - **不发草稿执行 Slash + Frecency**：行首键入 `/` 或点击工具栏 `/` 按钮（及快捷键）弹出 Slash 菜单；正文中间输入 `/`（路径/URL/正则）按普通字符处理不误弹窗；按 Enter 直接执行命令/子命令并**完整保留原有草稿文本与附件**；按 Tab 补全或执行高亮子命令；新建 `composer/commandFrecency.ts` 实现时间衰减频率排序。
   - **`/move` 目录选择器与快捷续行**：Composer 区域提供轻量目录选择器（桌面调 `ompStudioChrome.pickDirectory()`，Web 走路径输入弹窗，均触发 `session.move`；补充 `/cd` 别名；空会话静默迁移不插多余提示行）；接入 `input.continueShortcuts`（冷/热可读），禁用时 `.`/`c` 当普通消息发送，界面续行提示文案随配置动态显隐。
   - **Ask 表单全面升级**：自由文本输入框、Other 自定义回答与选项备注均支持粘贴图片 → 彩色图片芯片（键盘光标越过、单键删除、悬停/点击预览大图）；拖入视频按路径插入不卡顿；支持流式渲染 Ask 表单（消费 `conversation.tool.updated.askPreview` 边生成边展示问题、选项与 SVG 图示）；长问题（`askDialog` / 审批 / 表单）超行阈值折叠并提供展开/收起按钮与 `Ctrl+O` 快捷键提示；Swipe Deck 支持 `↑`/`k` 附加备注、`s` 跳过、`↓` 回看上一张并保留已选答案、悬停底部圆点预览摘要并点击跳转、折叠已回答卡片正确高亮已选项、表格型 Ask 使用各行自身标签不重复列标题。
   - **秘密粘贴与会话级保护**：`SecretNamePopover.tsx` 新增 **“不是秘密（Not a secret）”** 选项直接按普通文本粘贴；`NamedSecretsPane.tsx` 与 `/secrets rm #<n>` 对接 `secrets.session.list` / `secrets.session.remove` 逐条移除当前会话的秘密保护。
   - **步骤摘要、本地交接与细节**：`display.stepSummaries` 开启时在工具调用步骤用量行上方展示 `stepSummary` 一句话摘要；新增 `LocalHandoffDialog.tsx` 与 `/handoff --local` 及交接菜单本地模式入口（对接 `session.handoff.local.prepare` / `commit`，展示可编辑离线简报、标明来源与内容范围、确认建新会话）；流式图片（消费 `conversation.tool.updated.images` 顺序与尺寸）首帧按最终尺寸渲染，连续多图并排排列；草稿行首 Backspace 移除 `?`/`!`/`$` 模式芯片；`/loop` 运行期间草稿非空时调用 `loop.draftHold` 暂缓下轮触发、用户主动输入作单次 steer 不覆盖原循环提示词、Esc 暂停后下次发送恢复；重试耗尽仅渲染**单条清晰错误卡**并列出 `skippedFallbackModels`。

4. **F3：模块三（并行代理、`/tan` 实时卡片与 Work Tape）**
   - **`/tan` 双态融合**：新建 `apps/renderer/src/tan/{TanCard,TanFollowUpCard,TanPanel,TanDockInstances}.tsx` 与 `tan.css`，直连 `clientState.entities.tans` 与 `tan.start/list/get/followUp/abort`；主对话内联实时卡片按 **tangent 名称**标识，运行中展示实时活动，完成后展示完整报告与耗时/Token/费用；点击卡片头部展开轻量化追问框（调用 `tan.followUp`，回复呈现为独立跟进卡片，绝不唤醒主 Agent）；右上角“弹出到工作台窗口 / 停靠”按钮打开 `tan-view:<tanId>` Dock 面板（支持右栏/底栏/浮窗），与主卡片实时状态同步，关窗后原卡片完整保留。
   - **Work Tape 程序链与运行态**：消费 `work-tape.ts` 投射字段（`programChain`、`activeStep`、`evalHelpers`、`waitingPhase`、`waitingAgentIds`、`changedFilesCount`、`changesOmitted`）——多程序 Bash 卡片与 Work Tape 标题优先展示程序链（如 `Bash rg · sed · python3`），展开逐项见实际命令、耗时与退出码；等待控制台展示 `activeStep`；Eval 辅助调用展示 `evalHelpers` 可读摘要（目标/结果/错误）、可展开详情及 `waitingPhase`/`waitingAgentIds`；后台化 Bash/Eval 的最终输出与 Edit/Write 改动在对话、恢复会话、Agent Hub、复制、回退视图完整保留，改动文件过多时按 `changesOmitted` 展示汇总提示。
   - **子代理嵌套树、共享上下文与策略**：新派生子代理组上方展示可折叠“共享上下文”区；子代理 Dock 与 Agent Hub 名册按父子派生关系树状缩进并显示各自名称，父代理已结束而子代理仍在运行时保留暗色父占位行；正在查看的子代理结束/休眠/停止时平滑自动退回父代理或主会话；运行中卡片与等待行展示 `completionPercent` 与明确重试状态（兼容 `maxAttempts` 可选无分母格式，如 `retrying 3/10 in 18s` 或 `retrying #3 in 18s`）；`SubagentsPanel` 与设置界面支持按子代理配置 `task.agentMcp`/`mcp:`、`skills` 白名单、`task.agentCacheRetentionOverrides`、`task.maxIdleAgents`、`task.pendingJobs`（`handoff`/`block`）。
   - **扩展外部代理与作业**：展示清晰的“扩展来源”徽章（含 `extensionName`）；依据 `capabilities`/`disabledReasons` 将不支持的操作按钮置灰并提示原因。

5. **F4：模块四（回退中心、分支折叠与外部导入）**
   - **全功能升级版 `RewindDialog`**：拆分为 `conversation/rewind/` 模块，直连 `session.tree.graph`、`session.tree.compare` 及扩展后的 `session.rewind.preview/execute/undo`——左侧可点击分叉地图 + Branches 树图（展示同会话 + 衍生分叉计数、宽度不足时聚焦当前选中周边其余折叠为 `…`、`Alt+B` 在树图与条目列表间切换保定位）；右侧支持上下键/点击细粒度选中 `turn | message | thinking | assistantText | toolCall`，分叉点左右键/点击切兄弟分支并提供**并排对比视图**；支持停止进行中任务、可选生成分支摘要、重开历史 Ask、保留撤销回退与安全文件恢复；`760×900` 窄窗下左侧自动收起为顶部抽屉/标签。将 `/tree` 入口直接接入该对话框分支树图视图。
   - **侧栏与「历史」页分支折叠**：消费 `SessionHistoryEntry` 的 `parentSessionId`/`rootSessionId`/`branchCount`/`branches`，两处均默认折叠为 1 行（点击恢复最新活跃分支、行尾显分支数徽章）；左侧栏点击徽章/箭头原地轻展开子分支（首问摘要，一键直达）；「历史」页展开完整分支树，支持 `Home`/`End`/展开快捷键并与搜索筛选联动。
   - **外部会话导入升级**：`SessionImportPanel.tsx` 新增 **Antigravity CLI（`agy`）** 标签；默认筛选“当前项目”（`scope: "project"`），提供一键按钮与 `Tab` 快捷键切换“全部项目”（`scope: "all"`）；支持指定目标工作目录/工作区导入且传 `triggerTurn: false` 不触发新模型请求；确保导入会话呈现原生工具卡、todo、Claude `!` Bash。

6. **F5：模块五（模型、账号、自动图表与可观测性诊断）**
   - **Google AI Ultra、Antigravity 生图与供应商变更**：`NativeModelAccessPane` / `AccountStatusPane` 按 `priority` 将 **Google** 入口置顶（位于 Gemini API Key 之前），清晰区分 4 种状态（计划未开启不强登出 / 不符条件升级引导 / 禁用单独报错 / 月度额度耗尽暂停 + 预计重置时间 + 切 Gemini API Key / Antigravity 引导），支持 7 天设备绑定说明与撤销授权断开（展示 `signOutError` 若远端未确认），展示 `equivalentListPriceUsd` 与 Google Search 接地标识；`MediaWorkbench` / `canvas/` 支持 Antigravity CLI 生图改图、Nano Banana 3 默认标识、`compat.extraBody`（用 `StructuredEditor`）与根级 `fallbackImageCountBudget`（含 `off`）；同步更名 **OpenCode Console** / **Umans AI**；Yolo-Auto / Inception 下线提示；对 `pricingStatus === "unknown"`（如 Cursor）统一显“定价未知（Pricing unknown）”（注意保留 `fixed / free / included / variable / unknown / known` 原义）；`WebSearchPanel` 新增 `providers.webSearchProviderChoice`（注明失败直接报错不静默回退）与 `exa.searchMode`（`lite` / `full`）。
   - **Model Hub 价格-智能前沿图**：新建 `models/ModelFrontierChart.tsx`，使用 `RuntimeAvailableModel.intelligenceScore` 与有效融合价 `(3 × input + output) / 4`（仅绘制有有限分数且有正价的模型），在 `ModelConfigPage.tsx`（全部模型 / 角色分配）宽屏常驻右侧、窄屏折叠开关；已分配角色模型按独立“已分配（Assigned）”组着色，悬停显角色名/价格/智能分，点击定位或快捷分配；移除过时“最聪明/最便宜/最快”静态标签；**`ComposerModelPicker.tsx` 仅增加一个轻量入口按钮**，不在下拉里塞散点图。
   - **5 种新自动表格图表与紧凑长 JSON**：适配上游 `v19.5.0` `auto-graph` 的日历热力图（`calendar`）、混合单位计分卡（`scorecard`）、矩形树图（`treemap`）、权衡散点图（`scatter`）、桑基图（`sankey`）在 `NumericMarkdownTable.tsx` / `SvgFigureImage.tsx` 中的渲染与紧凑可读性（如 `vendor-auto-graph.ts` / `vendor-primitives.d.ts` 需要微调导出声明同步适配），并在 `ContentGallerySamples.tsx` 补齐 5 种新图表的逼真 Preview SVG 样本；升级 `JsonTree.tsx` 与 `ToolBody.tsx` 实现标量紧凑行、布尔数组 `■/□` 指示条与少数派索引汇总、超长数组按索引区间分组折叠带预览（避免大数组同步挂满 DOM）。
   - **20s 卡顿诊断、`/debug request`、`/perf` 与新配置**：`ActivityLine.tsx` + `RequestStallDetails.tsx` 在 `snapshot.requestStall` 触发时展示实时状态（兼容无分母 `maxAttempts?` 重试倒计时）与 SSE keep-alive 计数，展开见请求 ID/事件时间线/速率/重试与 3 个按钮（开 `/debug request` Dock、复制诊断、中止并重试 `diagnostics.request.abortAndRetry` + `F5`/`Alt+R`）；带 `turnLatency`（重试 / >1m 静默 / >1m TTFT）的消息保留可回看注记；悬停回合用量行（`[data-tip]`）显 TTFT/总耗时/请求 ID；新建 `diagnostics/RequestDebugPanel.tsx`（可停靠/弹出 Dock，直连 `diagnostics.request.read`，跟随当前查看的子代理/Advisor，支持 `/debug request`/`raw-sse`/`logs`，诊断中心提供快捷打开）；`DiagnosticsPage.tsx` 新增「性能采样（Perf）」标签页 `PerfDiagnosticsPane.tsx`（对接 `diagnostics.perf.read/export`，按天数查看 CPU 热点与按 UTC 小时聚合的 p95 卡顿图表、脱敏导出、`dev.perfSampling` 开关）及 `/perf [days]` 命令路由；补齐 `providers.anthropic.dumpRefusals`（设置 → 供应商 → 隐私 + 被拒提示附摘要与私密日志路径警示）、`usage.refreshInterval`（`30s`/`1m`/`5m`/`off` 真实控制前端用量轮询）、`composer.predictionTimeoutMs`、`hindsight.conversationTags`、`browser.relayBrowser`。

7. **F6：全量 Preview / `marks=off` / 双语 / 单元测试 / `?surface=195` 开发 Harness 与推送交付**
   - 所有新增读/写表面补齐逼真 Preview fixture，并验证 `marks=off` 无演示徽章/提示/toast。
   - 编写关键行为单测（草稿保护执行 Slash 与 Frecency、`/tan` 内联追问与 Dock 同步、`RewindDialog` 分叉图/细粒度/并排对比/窄窗、侧栏与历史分支折叠、底部作业摘要与托盘仅计 Agent、20s 卡顿与 `/debug request`、ModelFrontierChart、`JsonTree` 紧凑预览、扩展分层锁定提示、同页 `zh → en → zh` 状态保持）。
   - 在 `apps/renderer/src/test/runtime-migration-harness.tsx` 增加 `?surface=195` 专属开发验收页（受控隔离 typed client 真实路径 + `?preview=1` + `?preview=1&marks=off`，内置同页 `zh ↔ en` 切换保留草稿与状态），不进入生产导航与打包入口。
   - 跑通前端全部门禁：
     - `npm run check:selects`
     - `npm run check:motion`
     - `npm run check -- --only renderer`（含 TS 编译、核心渲染测试、`i18n.test.ts` 及你的新增行为测试）
     - `npm run build -w @omp-studio/renderer`（若云端已成功拉取 vendor 子模块并应用 overlay，必须通过 Vite 生产包构建）
   - 撰写 `doc/omp-19.5.0-frontend-delivery.md`，清晰列出：
     1. 新增/修改文件索引
     2. 实测门禁命令与结果（如云端受限于外网未跑 vendor Vite 构建须诚实注明）
     3. 需要本地 Phase 2 联合核验的细节清单
   - 确认 `git status` 中**只有 `apps/renderer/**` 与 `doc/omp-19.5.0-frontend-delivery.md`**，在 `feat/omp-19.5.0-frontend` 清晰提交并执行：
     `git push origin feat/omp-19.5.0-frontend`
   - 推送完成后向用户汇报交付结果。

现在请从环境初始化和阅读必读文档开始，按 **F0 → F6** 稳步推进，直至全部门禁绿灯并成功推送 `origin/feat/omp-19.5.0-frontend`。
```

---

## 2. 给后端 Worker & Orchestrator（GPT Astra）的 Phase 2 触发提示词

> **使用方式**：等云端 Claude Opus 汇报已推送 `origin/feat/omp-19.5.0-frontend` 后，在本地 GPT Astra（工作目录 `D:\Project\omp-studio\.claude\worktrees\omp-195-backend`，分支 `feat/omp-19.5.0-backend`）的**同一个会话窗口**粘贴下面这段即可一键完成合入、联调调优、Canary 构建、Bridge 探针与 Chromium GUI 终验：

```markdown
云端前端 Worker（Claude Opus）已基于我们的 Phase 1 真实契约完成全部前端交付，并已推送至远端分支 `origin/feat/omp-19.5.0-frontend`（交付清单见 `doc/omp-19.5.0-frontend-delivery.md`）。

请你作为总编排 Orchestrator 立即启动并一口气做完 **Phase 2（I1 → I5）全部本地闭环**：
1. **I1 拉取与合入**：在当前 `feat/omp-19.5.0-backend`（优先使用 `node .tools/build-cache/run.cjs` 执行构建/测试）运行 `git fetch origin && git merge origin/feat/omp-19.5.0-frontend`（验证零冲突）；读完 `doc/omp-19.5.0-frontend-delivery.md`，核对 `apps/renderer/vendor-auto-graph.ts` / `vendor-primitives.d.ts`（确保上游 `v19.5.0` 5 种新自动图表正常构建）、`settingsRegistryPreview.ts` 与真实 `v19.5.0` `orderedSettings()` 完整对齐、`window.ompStudioChrome.pickDirectory` 接线无误。
2. **I2 联调审阅与调优**：逐项对照 `doc/omp-19.5.0-adaptation-prd.md` §7.4 全部 9 大场景及 `doc/omp-19.5.0-contract-ledger.md` 审查并修复任何前后端衔接缺陷、类型/字段偏差、`< v19.5.0` 降级边界与性能问题。
3. **I3 全量源码与生产门禁**：顺序跑通并记录结果：
   - `npm run protocol:sync:check`
   - `npm run models:catalog:check`
   - `npm run check -- --production`
   - `npm run test:tooling`
   - `npm run omp:patches:regen` → `npm run omp:verify:patches`（确认结束后 vendor 干净）
4. **I4 Windows x64 Canary 与真实 Bridge 探针**：在 D 盘临时目录构建 `omp.exe` 与原生 addon（不覆盖本机安装版），隔离开发密钥验签与 `probeRuntimeIdentity`，针对真实 `omp --mode studio-host` 跑完 `v19.5.0` 专项 Bridge 探针（含 `@int:`、`proc://`、`/tan` 追问零主代理调用、细粒度 Rewind/分支图、`agy` 导入、`/debug request`、`/perf`、扩展分层、优雅退出零残留）并恢复干净 vendor。
5. **I5 Chromium GUI Harness 验收与文档归档**：对 `?surface=195`（受控真实 / Preview 有标记 / Preview `marks=off`）执行 Playwright/Chromium 矩阵验收（每页同挂载 `zh → en → zh` 保草稿与状态、`760×900` 英文窄窗 `scrollWidth <= innerWidth` 零裁切、`marks=off` 零演示提示、零 console/page error、结束后零进程/端口残留）；按规范增量更新 `doc/feature-index.md`，撰写最终迁移报告 `docs/migrations/omp-19.5.0.md`（诚实列明已验证与未验证的 macOS/Linux/SSH/真实外部 OAuth 边界）。

纪律重申：不修改 Studio 版本号 `0.2.16`、不改 `PREVIEW_MODE_SWITCH_ENABLED`、不打 Tag、不向 `origin/main` 推送、不触发付费 API 或真实外部登录。完成后汇报完整验收证据。
```
