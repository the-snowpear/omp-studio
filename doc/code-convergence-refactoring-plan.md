# OMP Studio 代码去屎山化重构计划（子代理可执行版）

> **核心策略**：不做大重写、不造新框架。按“**先止血防暗雷 → 收敛重复事实源与过度防御 → 收拢多写者生命周期 → 局部精简**”的顺序分 6 个波次、18 张独立任务卡推进。每张任务卡限定明确的文件所有权、非目标边界与最小验证命令，支持无冲突并行派发子代理。

---

## 一、子代理执行红线与防“新屎山”规范（所有任务卡强制遵守）

> 任何子代理在开始写代码前必须通读本节。违反任意一条即视为验收不通过，须退回重做。

### 1. 架构与分层红线（与 `scripts/architecture.test.mjs` 对齐）
- **严禁破坏单向依赖表**（`ALLOWED_INTERNAL_DEPS`）：例如 `client` 与 `host-client-api` 禁止互引，共享纯函数只能下沉到共同依赖 `@omp-studio/client-contract`；`apps/renderer` 禁止引入 Node 内置模块或 `electron`；`packages/*/src` 禁止引入 `@omp-studio/testkit`。
- **输入校验唯一处，绝不写输出校验器**：
  - Runtime 操作只在 overlay `*-protocol.ts` / `bridge-protocol.ts` 做一次输入校验；Host 自执行服务由该服务自己校验；Renderer / facade / preload 不做重复预检。
  - **禁止**对另一层输出做深解析或自检（含 `validate*Result` / `validate*Event` / `parse*Event` 等命名变体），跨层 DTO 用 TypeScript `as` 断言即可。
  - **不可删除的安全边界**：信封形状、认证、请求关联（`requestId`/`commandId`）、`runtimeEpoch`、`eventSeq`、`sessionId` 归属、`watermark`、脱敏、字节/数量预算、路径越界与参数注入检查必须保留。
- **拒绝“换皮造新屎山”**：
  - 不为 2~3 处重复引入通用框架（禁止新建“统一校验框架”、“通用表单引擎”、“通用富文本框架”、“通用插件总线”）。
  - **净减原则**：每张重构卡原则上应减少重复分支、隐藏状态或胶水层；如果抽完 helper 反而让调用方更绕、引入额外配置表或泛型体操，立刻回退方案。
  - **窄接口优先**：内部实现只声明调用方真实使用的最小接口，禁止为了“接口对称/完整”保留 `"not wired"` 抛错 stub 或 0 调用方的死方法。

### 2. 代码风格、UI 动效与状态管理规范
- **Renderer 动效 / 光效唯一机制**：
  - 动效时长、曲线、入场关键帧统一引用 `apps/renderer/src/styles/tokens.css`、`apps/renderer/src/styles/motion.css` 与 `apps/renderer/src/motion.ts`。不在组件 CSS 里自造入场 `@keyframes`、字面时长或裸 `cubic-bezier()`。
  - 卡片/面板指针光效统一复用 `apps/renderer/src/lux/LuxSpotlight.tsx`（`[data-lit]`）；**禁止**在组件里新增同步读取 `getBoundingClientRect()` 的 `onPointerMove` 光效回调，也**禁止**继续往 `apps/renderer/src/perf/tiers.css` 的 L2 区块追加页面专属关闭黑名单。
  - 若确有非 spotlight 的物理交互（如徽标倾斜），必须走 `requestAnimationFrame` 合并并在 `data-perf-tier~="L2"` / `motionReduced()` / `data-light="off"` 时短路不触发读写。
- **国际化与预览模式双轨**：
  - 凡新增或修改用户可见文案，必须在同一次提交补齐中英文，组件从 `useI18n()` 读取当前语言（不用模块加载期 `isZh()` 冻结文案），保证 `zh → en → zh` 切换无残留。
  - 严格遵守预览 / 真实数据互斥，不把 mock 写进 Host / client-contract / reducer。
- **状态单一写者**：
  - 同一领域身份（如 `draft → session`）或同一元数据更新（如会话标题），收拢到单一提交函数 / 失效入口，禁止靠多个平级 `useEffect` 竞态互相兜底。
- **测试尺度**：
  - 只写验证用户可感知行为、边界故障或真实回归的精简测试；**不要**为内部私有函数、纯类型映射或“拒绝畸形内部输出”写成套样板测试。

### 3. 工程与协作卫生
- **触碰 `omp-patch/` 的固定流程**：必须遵守 `npm run omp:overlay:apply` → 修改 → `npm run omp:patches:regen`；**严禁手写或手改 `.patch` 文件**。
- **文件所有权隔离**：每个子代理只修改本任务卡声明的“允许修改范围”内的文件；发现范围外的问题只记录在汇报中，严禁顺手重构无关大文件。
- **保护现场**：保留仓库内已有的未提交改动，严禁执行 `git reset --hard`、大范围格式化无关代码或遗留 `.bak` / 临时脚本。
- **禁止静默跳过验证**：每张任务卡完工前必须跑完卡内指定的 `npm run check -- --only ...` / 专项测试；未跑到的平台或条件必须在交付说明中显式声明。

---

## 二、分波次排期与并行依赖拓扑

```mermaid
flowchart LR
  W0["Wave 0: 止血与本轮UI收口<br/>WP-0A / 0B / 0C (3路并行)"]
  W1["Wave 1: 协议输出去复验与去深拷贝<br/>WP-1A -> 1B, 并行 1C"]
  W2["Wave 2: Desktop/Host 生命周期收敛<br/>WP-2A / 2B / 2C / 2D (4路并行)"]
  W3["Wave 3: Runtime 性能与能力源单一化<br/>WP-3A / 3B / 3C (改overlay统一regen)"]
  W4["Wave 4: Renderer 壳与 Dock 收敛<br/>WP-4A -> 4B -> 4C, 并行 4D"]
  W5["Wave 5: Renderer 局部精简与诊断结构化<br/>WP-5A / 5B / 5C / 5D (4路并行)"]

  W0 --> W1
  W0 --> W2
  W1 --> W3
  W2 --> W4
  W4 --> W5
```

> **编排说明**：
> - **Wave 0 优先**：先修 `regen-omp-patches.mjs` 丢文件暗雷（否则 Wave 1/3 改 Runtime 执行 `regen` 时会直接踩坑）与 `terminal-pty.ts` 永久锁死 bug，并趁上下文还热把本轮未提交 UI 改动收口干净。
> - **无文件冲突即可并行**：同一波次内标为并行的任务卡已按文件所有权切分干净，可直接同时启动多个子代理（或使用隔离 worktree）。

---

## 三、任务卡清单（可直接派发子代理）

### Wave 0 — 高危暗雷止血 & 本轮未提交 UI 收口（3 路并行）

#### `WP-0A` 工程脚本止血：`regen-omp-patches.mjs` 与 `check.mjs`
- **目标**：消除“干净 `apply → regen` 静默丢 `new file mode` 补丁”与“增量 `dist/test` 脏产物污染测试名单”两个流程风险。
- **涉及文件**：
  - `scripts/regen-omp-patches.mjs`
  - `scripts/check.mjs`
  - 对应 tooling 测试（如 `scripts/*.test.mjs`）
- **改动要点**：
  1. 在 `regen-omp-patches.mjs` 中：除 `git diff --name-only <upstreamCommit>` 外，同步探测 `SEAM_GROUPS` 已声明路径中的 untracked 文件（`git ls-files --others --exclude-standard`）；用临时 `git add -N`（intent-to-add）或等效无副作用方式让 `git diff` 包含 `new file mode` 文件，或对未纳入的文件显式报错阻断，确保 `omp-patch/patches/0003-studio-modes-and-pause.patch:2737` 与 `omp-patch/patches/0004-studio-extensibility.patch:7044` 不会静默丢失。
  2. 在 `check.mjs:91-104` 中：`suiteFiles(key, true)` 改为扫描源码目录 `test/*.test.ts`（映射到 `dist/test/*.test.js`）与 `test/*.test.mjs`，不再直接反枚举 `dist/test`。
- **明确不做**：不改动任何现有 `.patch` 内容，不改动 `CORE_NODE_SUITES` 列表语义。
- **验收命令**：`npm run test:tooling` + `npm run check -- --fast` + 在临时测试中验证已删除源码的旧 `dist/test/*.test.js` 不会被 `--all` 选中。

#### `WP-0B` 修复 PTY 降级永久污染（`terminal-pty.ts`）
- **目标**：隔离“native 后端加载失败”与“单次 `pty.spawn` 请求级失败”，杜绝 `requirePty = true`（SSH / Web 终端）因一次错误 `cwd` 永久锁死。
- **涉及文件**：
  - `apps/desktop/src/terminal-pty.ts`（L245-299）
  - 新增/补充 `apps/desktop/test/terminal-pty.test.ts`
- **改动要点**：
  1. 将 `loadNodePty()` 与 `pty.spawn(...)` 的 `try/catch` 拆开。
  2. 只有确定的 native 模块加载失败（`loadNodePty()` 返回 `null` 或抛模块加载错误）才把闭包级后端状态置为不可用。
  3. `pty.spawn(...)` 的同步异常保持请求级处理：不污染共享 `nodePtyOk`；按既有策略在 `requirePty = false` 时仅本次回退或透传错误，在 `requirePty = true` 时本次失败但后续正常请求仍可成功创建 PTY。
  4. 保留 pipes fallback 与强制 PTY 策略；同时把 `requirePty = true` 时的报错文案从固定 `"SSH terminal requires..."` 改为中性准确描述（或按调用场景区分，不影响已有单测断言）。
- **明确不做**：不重写 PTY 会话生命周期与缓冲逻辑。
- **验收命令**：`npm run check -- --only desktop` + 新增测试覆盖“首次 `pty.spawn` 抛同步异常后，第二次合法调用仍走 PTY（含 `requirePty = true` 与 `false` 两种模式）”。

#### `WP-0C` 收口本轮未提交 UI 改动（更新弹窗与诊断页）
- **目标**：消除本轮新增的 3 个维护性问题（自制 Markdown 方言、页面级光效/动效分叉、固化 Office 版本宣传）。
- **涉及文件**：
  - `apps/renderer/src/AppUpdateDialog.tsx`
  - `apps/renderer/src/styles/app-update.css`
  - `apps/renderer/src/DiagnosticsPage.tsx`
  - `apps/renderer/src/styles/diagnostics.css`
  - `apps/renderer/src/perf/tiers.css`
  - `apps/renderer/src/i18n/`（若文案调整）
- **改动要点**：
  1. **发布说明渲染**：删除 `AppUpdateDialog.tsx:70-105` 的 `parseNotes()` / `inlineNotes()`，改用项目已有依赖 `react-markdown` + `remark-gfm`，配合更新弹窗专用的受限 `components`（禁止原始 HTML、图片按安全占位或忽略、链接转为纯文本或走受控 `openUrl`）。**不引入**带工作区路径语义的对话 Markdown 组件。
  2. **光效与动效收敛**：
     - `DiagnosticsPage.tsx`：移除 `trackPointerLight` 与重复的 `.dx-hero-spot` / `.dx-action::before` 光标径向渐变，保留 `[data-lit]` 直接复用全局 `LuxSpotlight`。
     - `AppUpdateDialog.tsx`：弹窗头若保留徽标微倾斜（`--tilt-x`/`--tilt-y`），改为 rAF 合并且在 `L2` / `motionReduced()` / `data-light="off"` 时直接跳过；指针光斑层尽量复用统一光效规则并清理 `tiers.css:88-93` 中已不再需要的专属选择器。
     - `app-update.css:183`：用 `motion.css` 既有入场配方（如 `--motion-pop` / `--motion-sheet`）替代自定义 `@keyframes upd-badge-land`（去掉 `rotate: -14deg` 入场特例）。
  3. **去版本化宣传**：`AppUpdateDialog.tsx:344-350` 去除“现在可以在工作台中打开”这类绑定单一历史版本的宣传语，改为中性长期的“可选组件管理”提示入口（或由发布元数据驱动），补齐中英文。
- **保留不动**：保留本轮拆出的 `app-update.css`、`diagnostics.css` 和 `ActionCard` 抽象。
- **验收命令**：`npm run check -- --only renderer`（会自动跑 `motion` 规则检查），并在测试中验证代码围栏内 `# comment` / `- flag` 与嵌套列表正确渲染，以及 `zh → en → zh` 切换正常。

---

### Wave 1 — 协议输出去复验与快照去冗余深拷贝

#### `WP-1A` 移除业务 DTO 输出重复校验与 `WeakSet` 补偿机制（最高优先级）
- **目标**：落实 `AGENTS.md` “不写输出校验器”的分层决策，砍掉 `类型化构造 → 自检 → 丢弃返回值重解析 → WeakSet/deepFreeze` 整条冗余链。
- **涉及文件**：
  - `omp-patch/overlay/packages/coding-agent/src/studio/services/conversation-live-projector.ts`（L1294-1308）
  - `omp-patch/overlay/packages/coding-agent/src/studio/conversation-protocol.ts`
  - `packages/studio-protocol/src/validation.ts`（L483-571）
  - `packages/studio-protocol/src/conversation-validation.ts`（L472-663）
  - `packages/studio-host/src/conversation-events.ts`（L179-218）
  - `packages/host-client-api/src/facade.ts`（L2170-2202）
  - `scripts/architecture.test.mjs`（L210-218）
  - 关联过期单测（如 `conversation-parser-rollback.test.ts` 及纯测试输出拒绝的用例）
- **改动要点**：
  1. **Runtime 侧**：`conversation-live-projector.ts` `#emitParsed` 不再调用 `parseConversationRuntimeEvent(event)` 对自己构造的事件做全量重解析；保留内层不得覆盖信封字段的轻检查、字节截断与脱敏逻辑。
  2. **Host 信封侧**：`parseStudioEventEnvelope` 只校验**信封形状与安全路由字段**（`type`、`runtimeEpoch`、`eventSeq`、`stateVersion`、`occurredAt`、`event` 为非空对象且含非空 `kind`，以及 `state.changed` 的 epoch/version 一致性）；对 `conversation.*`、`session.telemetry.*`、`btw.changed` 等业务 payload 不再递归深解析字段白名单，直接类型断言透传。
  3. **Fanout & Facade 侧**：`ConversationEventFanout.forward()` / `#deliver()` 与 `facade.ts` `#onConversationForward` 只检查 allow-listed `kind`、非空 `sessionId`、epoch、watermark、单会话/全局预算限制，不再调用 `parseConversationRuntimeEvent`。
  4. **清理补偿机制**：移除 `conversation-validation.ts` 中围绕事件重解析存在的 `parsedEvents` `WeakSet`、`deepFreeze`、`isParsedConversationRuntimeEvent`、`OMP_CONVERSATION_PARSER_REUSE` 开关，以及失去生产消费者的输出 parser 代码（仍保留被用户输入或真实边界使用的 helper）。
  5. **加固架构门禁**：评估在 `scripts/architecture.test.mjs` 的 `OUTPUT_VALIDATOR` 正则中补充阻断新增长出的 `parse*RuntimeEvent` / `parse*Result`（避免换个前缀回流）。
- **明确不做**：不删除预算上限、脱敏、epoch 校验、eventSeq 缺口检测、resync 机制、或任何输入校验器。
- **验收命令**：`npm run omp:patches:regen`（因改 overlay，确认 `series.json` 与 `PATCHSET_VERSION` 同步）+ `npm run check -- --only studio-protocol studio-host host-client-api` + `npm run check -- --only renderer`。

#### `WP-1B` 消除快照发布链路的无消费者与相邻重复深拷贝（紧接 `WP-1A`）
- **目标**：消除 `packages/studio-host/src/runtime-projection.ts:61-79` `applySnapshot` 的无消费者返回副本及发布链路 3~4 次相邻 `structuredClone`。
- **涉及文件**：
  - `packages/studio-host/src/runtime-projection.ts`
  - `packages/studio-host/src/bridge-client.ts`（L305-325、L975-1040）
  - `packages/studio-host/src/runtime-session-controller.ts`（L70-165）
- **改动要点**：
  1. `applySnapshot` 返回 `void`（删除 L78 零消费者 `return structuredClone(response.snapshot)`）。
  2. 明确发布链路的所有权交接：每次 snapshot/event 发布至多在边界复制一次，消除 `applyEvent -> snapshot() -> #publishProjection()` 的双重连续 `structuredClone`，以及 `refresh()` 对已发布快照的重复 clone 与重复 `#publish`。
  3. 保留公开读取 API `projection.snapshot()` 返回隔离副本，防止外部调用方意外变异内部状态。
- **验收命令**：`npm run check -- --only studio-host host-client-api`。

#### `WP-1C` 收敛 `eventMatchesScope` 单一实现（可与 `WP-1A` 并行）
- **目标**：消除 `packages/client/src/scope.ts:9-41` 与 `packages/host-client-api/src/events.ts:108-130` 的双份 `eventMatchesScope`。
- **涉及文件**：
  - `packages/client-contract/src/`（新增或放在 `events.ts` / `scope.ts` 并从 `index.ts` 导出）
  - `packages/client/src/scope.ts`（改为 re-export 或删除后从 `index.ts` re-export）
  - `packages/host-client-api/src/events.ts`（改为导入并 re-export）
- **改动要点**：把纯函数 `eventMatchesScope` 放入双方共同依赖的 `@omp-studio/client-contract`；两端继续各自执行过滤，**不得删除** Host 侧过滤边界，也不修改 `ALLOWED_INTERNAL_DEPS`。
- **验收命令**：`npm run check -- --only client-contract client host-client-api`。

---

### Wave 2 — Desktop / Host / Platform 生命周期与接线收敛（4 路并行）

#### `WP-2A` 收窄单 Worker 内部接口并删除不可达池级方法
- **涉及文件**：`apps/desktop/src/runtime-session.ts`（L234-1958）
- **改动要点**：
  1. 在 `runtime-session.ts` 内为 `createSingleDesktopRuntimeSessionPort` 定义私有的窄类型 `SingleRuntimeWorkerPort`（只含外层池实际使用的 `attachSessionSink`、`start`、`stop`、`confirmClose`、`lastUnavailable`、`lastDisconnect`）。
  2. 删除单 Worker 中零调用方的 6 个池级方法：`rebind`、`switchSession`、`applyApprovalMode`、`isResident`、`evacuateResident`、`ensure`（`:1827-1953`）。
  3. 更新同文件内 `workerPortFactory` 的类型签名（如测试有 mock 需保持兼容，可让 `DesktopRuntimeSessionPort` 成为其超集，不破坏现有多会话/常驻池测试）。
- **明确不做**：保留池级与进程级两层生命周期；不修改外层 `createDesktopRuntimeSessionPort` 的行为。
- **验收命令**：`npm run check -- --only desktop`。

#### `WP-2B` 移除 `PlatformPort` 影子 `createProcessContainment` 能力
- **涉及文件**：
  - `packages/platform/src/platform-port.ts` & `packages/platform/src/containment.ts`
  - `packages/platform-win32/src/win32-platform-port.ts` & `win32-runtime-containment.ts` + 对应单测
  - `packages/platform-darwin/src/darwin-platform-port.ts` & `darwin-runtime-containment.ts`
  - `apps/desktop/src/host-factory.ts`（L230-299）
  - `apps/desktop/src/remote/host.ts`（L79-85）
- **改动要点**：
  1. 从 `PlatformPort` 中移除 `createProcessContainment`，同步删除 `platform-win32` / `platform-darwin` 的无消费者 wrapper、`host-factory.ts` 与 `remote/host.ts` 中抛 `"not wired"` 的 stub。
  2. 清理不再被引用的 `packages/platform/src/containment.ts`（先用 `git grep` 确认全库零剩余引用）。
- **明确不做**：**绝对不要**触碰或迁移 `packages/studio-host/src/runtime-process-port.ts` 与 `runtime-session.ts` 正在工作的真实进程控制路径。
- **验收命令**：`npm run check -- --only platform platform-win32 platform-darwin desktop`。

#### `WP-2C` 提取 `host-composition.ts` 共享 6 流接线 helper
- **涉及文件**：`apps/desktop/src/host-composition.ts`（L1101-1553）
- **改动要点**：
  1. 提取内部函数 `bindSessionStreams(session, controller, targetForwarders, onPublication)` 返回统一的 `() => void` disposer，统一接线/解绑 6 条流（`onPublication`、`onConversationEvent`、`onConversationResync`、`onTelemetryEvent`、`onBtwEvent`、`onComputerEvent`）。
  2. `DesktopHostCompositionImpl` 删掉 6 个零散的 `#unsubscribe*` 字段，改为单一 `#detachSessionStreams: (() => void) | undefined`。
  3. 同步抽取共享的 6 个 `IsolatedForwarder` 创建工厂，消除 L1172 与 L1743 重复声明。
  4. 严格保留根视图与 scoped view 的差异语义（`wanted`、`sessionRef.current` 守卫、`replayConversation`、`connectionChanges`）。
- **验收命令**：`npm run check -- --only desktop`。

#### `WP-2D` 收拢 `facade.ts` 普通 Host 本地命令收据模板
- **涉及文件**：`packages/host-client-api/src/facade.ts`（L1464-3750）
- **改动要点**：
  1. 将纯本地受理/重放/终态的命令族迁移到已有的 `#commandLocalTask`：`#commandUsage`、`#commandExtensibility`、`#commandMcp`、`#commandAgentDefinitions`、`#commandWorkspaceFile`、`#commandWorkspace`、`#commandArchiveToggle`、`#commandDelete`、`#commandSetApprovalMode`、`#commandP4`（以及 `#commandModels` 若通过轻量的 `onSuccess` hook 递增 `#modelReadEpoch++`）。
  2. 删除合并后不再使用的 `#runUsageCommand` 等重复模板方法。
- **明确不做**：不强行合并 `#commandInstall`、`#commandEnsure`、`#commandHostOperation`、`#commandSemantic` 以及付费/Runtime 命令路径。
- **验收命令**：`npm run check -- --only host-client-api`。

---

### Wave 3 — Runtime 性能热点与能力声明去镜像

> **协作注意**：`WP-3A` 与 `WP-3B` 均修改 `omp-patch/overlay/` 下互不重叠的服务文件，可先并行编码；合入后由最后一位或协调者统一执行一次 `npm run omp:overlay:apply` / `npm run omp:patches:regen` 刷新 `series.json` 与 `PATCHSET_VERSION`。

#### `WP-3A` Transcript 分页边界前置与轻量 `headCursor()`
- **涉及文件**：
  - `omp-patch/overlay/packages/coding-agent/src/studio/services/session-transcript-service.ts`（L277-645）
  - 对应 `studio-session-transcript*.test.ts`
- **改动要点**：
  1. 将 `projectConversationBranch` 拆为“轻索引/结构扫描（确定可见项 ID、分页切片范围及跨页 `toolCall → toolResult` 归属映射）”与“窗口内条目正文清洗投影（`sanitizePublicText` / `sanitizeToolArguments` / `projectToolMedia` / `expandModelMentionTags`）”两步。
  2. `readConversationTranscriptPage` 先定位分页区间再只投影该页条目，同时保证跨页 `toolResult` 仍正确关联其 `toolCall`。
  3. `headCursor()` 改为轻量查找最后一个公开可见条目的 `itemId`，不再对整条会话执行正文投影。
- **验收命令**：overlay transcript 测试 + `npm run check -- --only studio-host`。

#### `WP-3B` Evaluation 分块序列化缓存与 Judge 增量轮询
- **涉及文件**：
  - `omp-patch/overlay/packages/coding-agent/src/studio/services/evaluation-workspace-service.ts`（L280-510）
  - 对应 `studio-evaluation*.test.ts`
- **改动要点**：
  1. **分块报告缓存**：在 `task` 上按 `reportRevision`（或 `task.report` 引用）缓存 `JSON.stringify(task.report, null, 2)` 结果字符串，分块请求（48,000 字符）直接 `cached.slice(offset, offset + 48000)`；同时检查 `evaluation.runtime.report` 分块读取时不必要重复刷新 ratchet 的路径。
  2. **Judge 增量轮询**：`#run` 中每 300ms 的 `refresh` 改为记录上次已读 `offset`（利用已有非消费分页读取），仅拉取新增 items 增量更新 `rows`/`metrics`/`report`；参考同文件 `#refreshRatchet`（L651-660）对可见视图状态做变化对比，无变化时不递增 `revision` 也不广播 `#changed`。
- **验收命令**：overlay evaluation 测试 + `npm run check -- --only studio-host`。

#### `WP-3C` 消除 `scripts/runtime-artifact.mjs` 374 项能力手工镜像
- **涉及文件**：
  - `scripts/runtime-artifact.mjs`（L55-490）
  - `scripts/runtime-artifact.test.mjs`
  - `omp-patch/overlay/packages/coding-agent/src/studio/bridge-protocol.ts`（L1239-1358，若需抽纯数据声明文件）
  - `scripts/check.mjs`（可选：把纯 Node 可跑的声明一致性检查纳入 `arch` 或快速检查）
- **改动要点**：
  1. 将静态能力清单拆成**单一纯声明源**（纯 ESM/JSON 或零外部依赖模块，能在 workspace 构建前被 Node 直接读取、也能被 overlay 的 `bridge-protocol.ts` 直接导入），让 `runtime-artifact.mjs` 与 `bridge-protocol.ts` 共用同一份源声明生成预期 ID 列表和 `capabilityHash`。
  2. **严禁破坏验真闭环**：打包校验 `assertRuntimeIdentity` 必须继续拿这份静态源算出的期望哈希，去比对真实构建出的 Runtime 二进制 probe 返回的哈希；绝不能用被测二进制的输出回写期望值。
- **验收命令**：`npm run test:tooling` + `npm run check -- --production`。

---

### Wave 4 — Renderer 核心壳与 Dock 架构收敛

> **协作注意**：`WP-4A`、`WP-4B`、`WP-4C` 都会编辑 `apps/renderer/src/workbench/AppShell.tsx`，必须**串行执行**（按 `4A → 4B → 4C` 顺序）；`WP-4D`（`dock/` 目录）可与它们**完全并行**。

#### `WP-4A` 收拢 `draft → session` 单一提交边界
- **涉及文件**：
  - `apps/renderer/src/App.tsx`（L195-220）
  - `apps/renderer/src/workbench/AppShell.tsx`（L214-240、L635-661、L1820-1845、L2204-2209、L2792-2816）
- **改动要点**：
  1. 提取单一的 `adoptDraftSession({ sessionId, workspaceId, fromScope?, preview? })` 提交操作，在同一次调用中原子化完成：更新 MDI 文档 `ref`（清 `draftId`、置 `sessionId`）、迁移 Dock draft scope（`dock.store.adoptDraft`）与提交 `dockSelection`。
  2. 消除 `App.tsx:199-214` 提前修改 `document.ref.sessionId` 导致 `AppShell.tsx:2808` 绕过 `snapshotStarted` 门控的双写竞态。
  3. 保留现有草稿恢复与稳定宿主行为，不做全面路由重写。
- **验收命令**：`npm run check -- --only renderer` + 针对草稿新建、发送首条消息、切分支会话的回归测试。

#### `WP-4B` 统一同一 session 的历史元数据更新与失效通知（接 `WP-4A` 后）
- **涉及文件**：
  - `apps/renderer/src/workbench/AppShell.tsx`（L536-546、L1236-1375）
  - 可选抽出小型本地 helper（如 `apps/renderer/src/workbench/historyMetadataSync.ts`）
- **改动要点**：
  1. 收拢“查找某 session 的最佳元数据（含非占位符标题回退）”与“向三份 read model + provisional 层广播单条 session 属性 patch（标题、归档、置顶等）及失效刷新”到一个统一控制器/helper，避免每加一个属性就复制四路同步逻辑。
  2. **保留**全局 history、历史页 catalog、侧栏 `projectHistoryCache` 各自不同的分页窗口与查询范围，不强行合并成单一大数组。
- **验收命令**：`npm run check -- --only renderer`。

#### `WP-4C` 统一 Slash 执行器与领域收尾语义（接 `WP-4B` 后）
- **涉及文件**：
  - `apps/renderer/src/composer/`（新增共享执行模块如 `executeSlash.ts`，保持 `commands.ts` 纯解析不变）
  - `apps/renderer/src/workbench/AppShell.tsx`（L1897-1988）
  - `apps/renderer/src/workbench/WorkbenchCanvas.tsx`（L2211-2297）
  - `apps/renderer/src/CapabilitiesPage.tsx`（L470-485）
- **改动要点**：
  1. 抽取一份共享 Slash 执行管线（可用性检查、破坏性确认、native-ui 跳转、side/btw、预览分支、typed command、`operator.invoke`、回执收尾），将入口专属的 toast/状态反馈通过回调注入。
  2. 修复已经出现的双实现漂移：把 `compact`（含取消态）、`builtin.commit`（selective commit handoff）、`/pin`（`onPinCompleted`）、`local-files` 参数透传全部收口到共享执行器，移除 `CapabilitiesPage.tsx:475-476` 的外溢特判。
  3. **禁止**把 Host 输入校验搬到 Renderer，保持 `commands.ts` 纯解析。
- **验收命令**：`npm run check -- --only renderer` + 覆盖从 Composer 与 CapabilitiesPage 执行 `/pin`、`/compact`、`/commit` 的行为测试。

#### `WP-4D` 收敛 Dock 动态面板（`file`/`diagram`）共性生命周期（可与 `4A/4B/4C` 并行）
- **涉及文件**：
  - `apps/renderer/src/dock/DockContext.tsx`（L64-93）
  - `apps/renderer/src/dock/model.ts`（L633-694）
  - `apps/renderer/src/dock/pins.ts`（L10-63）
  - `apps/renderer/src/dock/store.ts`
  - `apps/renderer/src/dock/DockMenus.tsx`（L256-260）
- **改动要点**：
  1. 为 `file` / `diagram` 这类共性动态实例族提取统一的 descriptor 携带、preset 排除/保留（`preserve*`）、pin 合并/回写、跨表关闭广播和 undo 保护辅助逻辑。
  2. 在 `DockContext.tsx` 中用统一的动态 definitions 注册入口替换分散的 `fileDefinitions` / `diagramDefinitions` 重复 state 与错借的 `BrowserPageDefinitions` 类型名。
  3. 顺手修复已确认的漏接线 bug：`DockMenus.tsx:256-260` 补上 `isDiagramPanelId`（与 `DockRegions.tsx:932` 一致）。
- **明确不做**：不重写 Dock 引擎，不强行抹平 `browser` / `agent` 的独有生命周期规则。
- **验收命令**：`npm run check -- --only renderer`。

---

### Wave 5 — Renderer 局部精简与诊断结构化（4 路完全并行）

#### `WP-5A` 合并 `useFeatureSettings` 双生命周期
- **涉及文件**：`apps/renderer/src/settings/useFeatureSettings.ts`
- **改动要点**：抽出内部 hook `useFeatureSettingsOwner({ client, target, enabled, preview })` 统一承载 state、owner/epoch refs、加载、重置、卸载清理与 `refresh`；`FeatureSettingsProvider` 与 standalone `useFeatureSettings` 分别实例化它，保留两种用法与目标隔离。
- **验收命令**：`npm run check -- --only renderer`。

#### `WP-5B` 让 `GitHubPanel` 接入共享失效链并补 `remote` 透传
- **涉及文件**：
  - `apps/renderer/src/git/GitWorkspaceContext.tsx`（L109-124）
  - `apps/renderer/src/git/GitHubPanel.tsx`（L23-86、L248-264）
- **改动要点**：
  1. 先为 `GitWorkspaceContext.executeGithub` 增加可选 `remote` 参数并透传到 `client.command("github.execute", ...)`，绝不静默退化成默认 `origin`。
  2. 让 `GitHubPanel`（含 `login` 与 `GitHubCollection.execute`）在存在 `shared` 时走 `shared.executeGithub` 并订阅 `shared.githubRevision`，同时保留无 Provider 时的 standalone 回退。
- **验收命令**：`npm run check -- --only renderer`。

#### `WP-5C` 抽取 `ModelParametersDialog` 公共高级参数片段
- **涉及文件**：
  - `apps/renderer/src/models/config/types.ts`
  - `apps/renderer/src/models/config/drafts.ts`
  - `apps/renderer/src/models/config/ModelParametersDialog.tsx`
- **改动要点**：
  1. 只抽 override 与 custom 完全一致的公共字段类型、初始化/序列化/判等 helper 与 JSX 渲染片段，同时修齐已出现的文案漂移（L113 vs L220）。
  2. 明确保留 override 三态继承（`inherit`/`true`/`false`）、custom 布尔默认值及各自专有字段；**严禁**引入配置驱动的通用表单引擎。
- **验收命令**：`npm run check -- --only renderer`。

#### `WP-5D` 诊断原因与退出信息结构化
- **涉及文件**：
  - `packages/studio-host/src/runtime-resolver.ts`（L540-635）
  - `apps/desktop/src/runtime-session.ts`（L685-700、L1450-1705）
  - 相关契约类型（`packages/client-contract` / `packages/studio-protocol`）
  - `apps/renderer/src/diagnosticsModel.ts`（L150-195、L690-725）
- **改动要点**：
  1. 在源头附加稳定枚举分类码（如 `rejectionCode`、`disconnectCode`）与结构化退出参数（`exitCode?: number | null`、`exitSignal?: string | null`），保持向后兼容（新增可选字段，不破坏旧格式）。
  2. `diagnosticsModel.ts` 优先按稳定分类码与结构化参数渲染中英文文案，原有英文整句查表与 `PROCESS_EXIT_RE` 退居兼容 fallback（供老日志/远端旧 Host 兜底）。
- **验收命令**：`npm run check -- --only studio-protocol client-contract studio-host desktop renderer`。

---

## 四、子代理派发 Prompt 模板（复制即用）

每次把某张任务卡交给子代理执行时，用以下模板封装 Brief，把规范约束和防跑偏边界锁死在输入里：

```markdown
你是 OMP Studio 重构执行子代理，负责完成任务卡 `<WP-ID>：<标题>`。

### 必读上下文
1. 先读取仓库根目录 `AGENTS.md` 与本任务涉及的目标源码及对应测试。
2. 严格遵守以下防“新屎山”硬约束：
   - 只修改本任务卡声明的允许文件；禁止顺手重构无关文件，禁止回退或覆盖仓库中已有的未提交改动。
   - 不新增输出校验器（`validate*Result`/`validate*Event`/`parse*Event` 等），不重复做输入校验；不删除安全/预算/epoch/seq/脱敏边界。
   - 不造通用框架或过度抽象；追求净减重复状态与多写者；内部接口保持最小窄类型，不留 `"not wired"` stub。
   - 如涉及 Renderer UI：遵守 `motion.css`、`light.css`、`LuxSpotlight` 与 `useI18n()` 双语要求（中英文同步、不冻结语言、不破坏预览/真实互斥）。
   - 如涉及 `omp-patch/`：按 `omp:overlay:apply` → 修改 → `omp:patches:regen` 流程执行，绝不手改 `.patch`。

### 任务范围
- 目标：<粘贴任务卡“目标”>
- 允许修改文件：<粘贴任务卡“涉及文件”>
- 改动要点：<粘贴任务卡“改动要点”>
- 明确不做：<粘贴任务卡“明确不做”>

### 验收与汇报要求
1. 执行验证命令：<粘贴任务卡“验收命令”>
2. 完工后仅汇报以下 4 项（简洁 factual）：
   - 修改/删除的文件清单与净行数变化
   - 消除了哪几处重复事实源/多写者/冗余机制
   - 实际运行的验证命令与结果
   - 发现的任何范围外风险或未覆盖项（不要自行越界修改）
```
