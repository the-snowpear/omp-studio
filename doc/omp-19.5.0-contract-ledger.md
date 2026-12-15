# OMP 19.5.0 上游契约台账

本表服务于 `doc/omp-19.5.0-execution-plan.md` §2 的前后端对接。B0 对照记录取自正式标签的 Git 对象。文末「Phase 1 交付契约」记录最终实现、能力门控和离线验收。前端可按该节对接真实 Runtime。

| 核查项 | 19.4.3 → 19.5.0 |
| --- | --- |
| 上游提交 | `95ebe3e61da61c2d6e1bfaee8e95f604db5312f0` → `a5f826f1852f60006122faf97da8a784dee50396` |
| 最终 Runtime | `19.5.0-studio.5`。补丁集内容摘要 `sha256:88ae9b506b8c9ac267e24e24b14f049f2111c5c3fed6eea38c0ff20a3b70cc5c`。四个接缝组依次涉及 13、79、31、122 个文件。 |
| 工具链声明 | 两版根 `package.json#packageManager` 均为 `bun@>=1.4.4`，`rust-toolchain.toml` 均为 `nightly-2026-11-08`。根清单和 `bun.lock` 有变更，锁文件 Git blob 由 `66d31728de326d014d64bca3dfcc935979301ed1` 变为 `77452b364b94bb628df3eee904980b1bbccc9c90`。安装与编译以 B0 实机日志为准。 |
| 路径约定 | 下文未加包名的上游源码路径均相对于 `omp-patch/vendor/oh-my-pi/packages/coding-agent/src/`。可以在 vendor 内用 `git show v19.5.0:packages/coding-agent/src/<路径>` 独立复查。 |

## 设置注册表

`config/all-settings.ts#orderedSettings` 保留域顺序和域内声明顺序，新增 `perf/settings.ts` 域。下表对照两个标签中该模块导入的各域及其 `register` 声明。两处动态注册（`magicKeywords.<id>` 和各提供商的 reset window）在两版产生相同 ID。按配置 ID 比对得到 **新增 18 项、移除 7 项**。

| 上游声明 | 新增配置 ID 和默认值 |
| --- | --- |
| `autolearn/settings.ts` | `autolearn.maxTurns` = `10` |
| `tools/browser/settings.ts` | `browser.relayBrowser` = `"auto"` |
| `session/context-settings.ts`、`session/compaction/registry.ts` | `compaction.idleMethodOrder` = `["spotlight", "shake"]`，`compaction.spotlightTargetTokens` = `64000` |
| `modes/settings.ts` | `composer.predictionTimeoutMs` = `15000`，`display.stepSummaries` = `false`，`input.continueShortcuts` = `[".", "c"]` |
| `perf/settings.ts` | `dev.perfSampling` = `false`，环境变量 `PI_PERF_SAMPLING` |
| `extensibility/settings.ts` | `enabledExtensions` = `[]` |
| `web/settings.ts` | `exa.searchMode` = `"lite"` |
| `hindsight/settings.ts` | `hindsight.conversationTags` = `[]` |
| `session/settings.ts` | `providers.anthropic.dumpRefusals` = `false`，`providers.webSearchProviderChoice` = `false` |
| `task/settings.ts` | `task.agentCacheRetentionOverrides` = 空覆盖表，`task.agentMcp` = `{}`，`task.maxIdleAgents` = `16`，`task.pendingJobs` = `"handoff"` |
| `config/model-settings.ts` | `usage.refreshInterval` = `"5m"`，枚举 `30s / 1m / 5m / off` |

| 移除的配置 ID | 旧导出 |
| --- | --- |
| `async.enabled` | `cfgAsyncEnabled` |
| `bash.autoBackground.enabled`、`bash.autoBackground.thresholdMs` | `cfgBashAutoBackgroundEnabled`、`cfgBashAutoBackgroundThresholdMs` |
| `bash.reapBackground` | `cfgBashReapBackground` |
| `eval.autoBackground.enabled`、`eval.autoBackground.thresholdMs` | `cfgEvalAutoBackgroundEnabled`、`cfgEvalAutoBackgroundThresholdMs` |
| `encourageEdits` | `cfgEncourageEdits` |

既有键的默认值变更包括 `edit.mode` 从 `hashline` 到 `sloppy`，`treeFilterMode` 从 `default` 到 `branches`，`compaction.idleEnabled` 和 `providers.anthropic.cacheKeepalive` 从 `false` 到 `true`。这些默认值仅适用于没有显式覆盖的条目。上游证据分别为 `edit/settings.ts`、`modes/settings.ts`、`session/context-settings.ts`、`session/settings.ts`。

`disabledExtensions` 配置 ID 保留。旧名 `cfgDisabledExtensions` 现在是组合读取器，计算禁用列表扣除显式启用列表后的有效值。两张原始表的句柄为 `cfgDisabledExtensionList` 和 `cfgEnabledExtensions`，均按 append 合并。层来源除 global/project 外还可能有 `--config` overlay。最终 `ExtensionConfigLayer` 增加 `overlay` 来源，可向前端返回覆盖原因。I1 需用真实注册表复核设置预览、文案及已配置用户值。

## 模型与自动图表

| 计划字段或视图 | 标签中的数据来源 | 集成约束与待验项 |
| --- | --- | --- |
| `RuntimeAvailableModel.intelligenceScore` | `packages/catalog/src/types.ts` 声明 `int?: number \| null`，`packages/catalog/src/identity/metrics.ts` 提供 `catalogMetricsOf`、`CatalogMetricsIndex`、`applyCatalogMetrics`。`modes/view-model/overlays/model-frontier.ts#frontierModels` 实际读取有限的 `item.model.int`。 | 对外可改名为 `intelligenceScore`。遇到 null、缺值或非有限数时省略。B4 需用重建目录核对含分数及无分数模型。 |
| 价格与 Assigned | `model-frontier.ts#blendedPrice` 取有效每百万 token 费率 `(3 × input + output) / 4`。各路由按逻辑模型折叠，取众数价，同票取低价。图上仅保留有分数且有正价的模型。`frontierPoints` 以已分配角色单列组。 | 零价点在上游前沿图外。列表的 `pricingStatus` 单独按已知费率判断；缺少公开费率不能解释为免费。B4/I1 核对缺价、免费与多路由模型。 |
| Google AI Ultra、AGY、拒绝与配额 | `packages/catalog/src/compat/rules/auth/google-ai-ultra.kdl` 定义授权、登录提示、Google 管理地址及 7 天设备绑定。`packages/ai/src/registry/oauth/google-ai-ultra.ts` 导出 login/refresh/sign-out；`packages/ai/src/usage/google-ai-ultra.ts` 是用量源；`packages/ai/src/images/antigravity-cli.ts` 负责 AGY 图像。 | B4 对接登录禁用、资格、配额、停服、等效列价、grounding 和 `extraBodySupported`。仅从实际凭据、模型能力或供应商元数据填可选字段。该核查没有进行在线授权、撤销、计费或图像生成。 |
| 自动图表（PRD §6.3） | `auto-graph/table-data.ts#analyzeTable` → `auto-graph/chart-plan.ts#planChart / buildChart / worthCharting` → `auto-graph/chart-svg.ts#renderChartSvg`。新增 kind 为 `calendar`、`scorecard`、`treemap`、`sankey`，另扩展已有 `scatter` 的权衡散点图。 | 现有 Renderer 五函数浏览器入口签名保留。I1 应用五组代表性数据检查生成 SVG、不同币种、分数 `24/24`、窄宽及图例；无需为每种图另建 Renderer 入口。 |

图表源码的实际新导出位于 `chart-plan.ts`，分别为 `CALENDAR_DAY_MS`、`ChartSankey`、`SankeyNode`、`hasEnoughValues`、`isRemainder`、`sankeyShape`；旧导出 `MAX_SHARE_SEGMENTS` 移除。`chart-svg.ts` 和 `table-data.ts` 的顶层导出名集合保持一致。上游测试样例见 `packages/coding-agent/test/auto-graph-{chart-svg,planner,table-data}.test.ts`。`ui/transcript/figures/svg-source.ts` 在正式标签中不存在，来自 Studio overlay；重放后再检查 Renderer 的 Vite 别名和 SVG 安全处理。

## 请求诊断和性能

| 承诺的 Bridge 表面 | 上游证据 | 适配与待验项 |
| --- | --- | --- |
| `diagnostics.request.read`、`requestStall` | `session/agent-session-handle.ts` 提供 `requests: RequestMonitor`，`session/request-trace.ts` 的 `live` 为在途、`last` 为最新（可已结束）。`RequestTraceState` 提供 `firstFrameAt / lastFrameAt / lastPingAt / frames / pings / rate`。 | 本地 trace 的数值 `id` 与 HTTP 的 `response.requestId` 属于不同标识空间。上游没有公开的完整 phase 枚举；只依据观测值和回合结束原因投影。心跳独立计数，不能计作首个数据帧。 |
| 重试记录、重试倒计时 | `packages/ai/src/types.ts#ProviderRetry` 字段为 `at, attempt, maxAttempts?, status?, reason?, delayMs`，经 `onProviderRetry(retry, model?)` 送入 trace；`stallSignal` 为中止信号。`ui/transcript/messages/request-line.tsx` 的显示阈值为 20,000 ms。 | `nextRetryAt = at + delayMs`，`message` 对应 `reason`。§2 草案中的必填 `maxAttempts` 与上游无上限重试不兼容。B1/B4 需让读取方能表示未知上限；I1 验证无分母的显示。 |
| `diagnostics.request.abortAndRetry` | `RequestTrace.restart(): boolean` 中止当前尝试并由会话重试机制接管；镜像可将该动作转发给所在工作线程。 | 对准所选会话和 agent 的 live trace。abort/retry 成功回执必须反映原调用结果，重复或请求已结束需区分。 |
| `mode: raw-sse / logs` | `debug/raw-sse-buffer.ts` 的 `RawSseSource.snapshot()` 含带 sequence 的 response/event 记录及丢弃计数。上游保留上限 1,000 条、512,000 字符、每条事件 64,000 字符。`debug/report-bundle.ts#createDebugLogSource` 单独提供日志来源。 | B4 需按游标、所有者与模式分段，在跨 Bridge 前做脱敏、限长和截断标识。源缓冲自身的容量不等于已完成 Studio 脱敏；response 头仅在 trace 中排除 set-cookie。 |
| 回合延迟与拒绝 | `packages/ai/src/types.ts` 的 `ttft / duration / providerRetries / longestSilenceMs`；`RequestMonitor.finish` 只把至少 60,000 ms 的最长静默写回。拒绝记录由 `session/provider-refusal.ts` 的 `provider_refusal` custom entry 与 `packages/ai/src/providers/anthropic-refusal-timeline.ts` 提供。 | 历史记录可能缺少静默值；实时 20 秒提示和历史记录的 60 秒阈值应分别使用。结构化摘要需与报告路径、设置及当前会话对应。 |
| `diagnostics.perf.read` | `perf/report.ts#readPerfReport(days)` 先归并该 agent dir 的 WAL，再读 `perf.db`。`loadPerfReport(dir, days, now)` 可用于受控目录。默认 7 天，支持 1–30，空库可返回 undefined。报告含 `threads[].windows`、`eaters[].ownMs/totalMs`、`stalls.count/totalMs/p50Ms/p95Ms/worst/buckets`。 | 采样范围是 agent dir 下多线程的窗口，不能标为当前会话独占；`sampleCount` 明示采用哪个窗口口径。`ownMs` 含归属给该调用点的非自身代码，不宜无说明地当作 CPU self time。 |
| 性能分桶与 `diagnostics.perf.export` | `stalls.buckets` 为 **时长阈值直方图**：50、100、250、500、1000、2500 ms。只有 `worst` 中最严重的 12 条带时间。`perf/report.ts#queryReport` 从 SQLite 的带 `at` 的 `stalls` 读取覆盖区间。 | 计划的 `bucketAt/maxLagMs/p95LagMs/stallCount` 是**按时间分桶**；须按原始 stall 的 `at` 聚合，或向后兼容提供时长直方图。不能用直方图标签、最严重 12 条伪造完整曲线。导出须生成脱敏资源并沿 `ProcessCaptureResult` 返回，等待 B4 行为证据。 |

`debug/debug-request.ts` 定义的是 CLI 的进程信号文件协议，支持 `profile / report / memory`。实时模型请求面板读取 `RequestMonitor`。这两个入口可独立验证。

## 会话、作业与工作台操作

下列各行保留 B0 源码核查时提出的验证问题。文末记录 Phase 1 的协议镜像、Host 路由和 Runtime 行为实测。可执行文件的 Canary 探针安排在 Phase 2。

| §2 操作或字段 | 固定标签的来源与差异 | 后续验证 |
| --- | --- | --- |
| `composer.mentions.read`、`sessionCapabilities` | `autocomplete/mentions/{parse,scopes}.ts` 以 `int` 命名空间对应 `integrations` 类别。`sources/integrations.ts` 将 prelude 和 MCP 资源汇总，接受项的 `insertText` 是实际资源 URL。 | B2 将旧 Studio `mcp` scope 映射至 `int`，保留 `mcp://` 资源和旧记录。会话能力读取实际激活状态，选择候选项与已经激活需分别测试。 |
| `resource.read`、`StudioJobSnapshot.latestLine` | `internal-urls/proc-protocol.ts#ProcProtocolHandler` 与 `async/job-output.ts`，流有 `id/kind/firstKeptLine/open/replacedBy`，种类为 `output/pipe/file`。 | B2 对 owned job 解析 proc URI，覆盖管道、重定向文件、日志截断与作业结束。 |
| `extensions.layers.get/set` | `modes/components/extensions/dashboard-runtime.ts` 从项目、全局、overlay 取来源，并单独处理 MCP 配置的落点和运行中更新。有效禁用列表算法见上文。 | B2 验证精确层读写、锁定原因、重载及旧端 Host 兜底；不得由显示层猜原因。 |
| `session.move` | `session/project-move.ts#moveProject`、`session/live-project-move.ts#applyMoveControl` 实现搬迁与运行中重映射。`session/session-move-notice.ts#isEmptySession` 同时检查消息数和是否 streaming。 | B2 区分空闲空会话的静默搬迁、已有会话的记录、失败后的 cwd；验证原 sessionId 持续可用。 |
| `secrets.session.list/remove` | `slash-commands/builtin-session.ts#handleSecretsTui` 从 `obfuscator.getNamedSecrets()` 筛选 `ephemeral` 且有编号的条目。按编号定位后调用 `removeNamedSecret(entry.id)`。持久化 secret 另存于 `userSecretStore`。 | B2 返回所需元数据，分别验证数字及字符串引用、会话隔离，以及移除不会触及持久化同名条目。 |
| `session.handoff.local.prepare/commit`、`stepSummary` | `session/compaction/local-handoff.ts#localHandoff(entries,cwd)` 返回可供复核的 JSON **字符串或 undefined**；只读 reset boundary 之后的历史。`step-summary/step-summarizer.ts` 从 `model_usage` 恢复摘要。 | B2 验证无可交接内容、编辑后的 brief 与新会话身份；历史步骤摘要允许缺省。 |
| `loop.draftHold` | `modes/controllers/input-controller.ts` 保存循环提示并处理 steer、Esc 和输入草稿。终端控制器依赖其本地编辑器状态；上游并未提供同名 Bridge 命令。 | B2 为 Studio 挂载的当前会话转发 holding 状态，验证草稿恢复与清空后续行。 |
| `tan.start/list/get/followUp/abort`、`tan.changed` | `modes/controllers/tan-command-controller.ts#start(work,images?)` 只返回 boolean；成功后发送含 `jobId/agentId/work/sessionFile` 的 custom message。已完成的 clone 可 detach 为 parked，被中止的走 aborted。 | B3 通过实际 registry、job 和记录建立 `TanSessionView`，关联 parentMessageId、follow-up 身份、usage、终态与重连；按 capability 区分不支持追问的状态。 |
| `programChain/activeStep`、外部代理与子代理策略 | `tools/shell-commands.ts#shellStep / traceCommands` 读取 `ShellTrace`。`traceCommands` 为 Tape 选择长于阈值的已结束调用与在途候选，只是摘要。`extensibility/extensions/{agent-run,async-jobs}.ts` 承载扩展代理与作业，`onFollowUp` 是可选能力；`task/settings.ts` 定义每代理 MCP 和缓存覆盖。 | B3 若要完整程序链，需读取实际调用节点和时间，不能将少数摘要认作所有子进程。核对每种来源支持的操作、已完成输出、变更文件数和策略来源。 |
| `session.tree.graph/compare`、历史分支 | `session/conversation-tree.ts` 的 `sessionConversationTree / sessionConversationPaths / buildConversationTree` 用 split/leaf 和持久化 entry ID 表示分歧、路径及提示摘要。 | B3 将历史路径和内容块投影至计划的节点 kind、lane、blockIndex 和对应 leaf；验证空分支、兄弟分支展开、历史恢复到正确目标。 |
| `session.rewind.preview/execute` | `session/agent-session.ts#navigateTree` 源码支持 `keepPart`、`summarize`；Ask 的 `allowAskReopen` 可先返回 `{toolCallId,html}` 而不改叶，再传 `reanswerAskResult` 建立兄弟分支。 | B3 将 UI 的 blockIndex/toolCallId 映射至真实 entry/part；验证 stop-in-flight 顺序、摘要和 Ask 取消/重答时的历史与文件行为。 |
| `session.import.list/execute` | `session/agy-session-store.ts#AgySessionStore` 实现 `ForeignSessionStore`，source 为 `agy`，列表合并索引与本机轨迹并跳过隐藏或无 transcript 的条目。缺 workspace 时可回退到进程 cwd；列表返回的 `ForeignSessionInfo` 并不保证含 model、thinkingLevel。 | B3 实测 project/all、目标 cwd、缺失元数据和 `triggerTurn:false`；有来源时才补充模型、思考级别。 |
| 压缩、流式 Ask、拒绝与模型跳过 | `session/compaction/labels.ts` 的 idle trigger 区分 `cold-resume / idle-timer / model-switch`。`session/turn-recovery.ts` 记录不适合上下文的模型 ID，内部数组为字符串；`session/provider-refusal.ts` 用 custom entry 记录拒绝。 | B2/B4 在产生事件时投影结构化数据；已完成的 Ask 回放与仍在流式更新的只读预览分别验证。区分未知 contextWindow、原因及拒绝报告的可用性。 |
| Renderer 专属 Dock ID | §2.2(I) 的 `request-debug` 与 `tan-view:${string}` 属于 Studio 窗口布局，来源分别是已有的诊断读取和 `TanSessionView`。 | I1 用真实菜单、停靠/弹出与跨视图事件同步核对。 |

## B1 字段落点

- `state.ts` 和 `process-diagnostics.ts` 允许省略重试上限。`LiveRequestDiagnosticsInput` 与 `LiveRequestDiagnostics` 供 RuntimeView 读取；中止并重试、性能读取和导出在 Workbench 的诊断操作组。性能导出产物的 kind 为 `perf`。进程信号采集仍只接受 `profile / report / memory`。性能报告的 `sampleCount` 统计该 agent 目录中各线程的采样窗口数。
- `ModelAuthProviderSummary`、`AccountStatusEntry` 与现有 `ModelAuthProvider`、`StudioAccountStatus` 使用同一线格式。登录变体的 id 可扩展，既有 `loginVariant` 标量字段保留。模型目录的原生定价状态是 `fixed / free / included / variable / unknown`，Studio 兼容接受 `known`。旧目录的全零占位值本身不足以证明免费，明确标记的订阅和浮动费率保留原义。
- `models-config-schema-bundle.ts` 将 `fallbackImageCountBudget` 定义在 **models.yml 根层**。上游默认 5，允许正整数或 `"off"`。它不同于每模型的 `imageCountBudget`。根配置读取对应 `ModelConfigReadModel.fallbackImageCountBudget`。`ModelOverridePatch.extraBody` 对应 YAML 的 `compat.extraBody`；上游 OpenAI 图像适配器直接读取模型配置，媒体目录用 `extraBodySupported` 表示是否支持。B4 已在隔离环境验证配置读写、图像请求分发及失败回退。

## 验证记录

两个正式标签的源码比对确定了设置声明、动态 ID、类型和导出。以下记录本机运行过的门禁，以及交接给前端的具体线格式和行为。

### 已运行的后端检查

- B0 正式标签解引用为 `a5f826f1852f60006122faf97da8a784dee50396`。四份接缝经 regen 生成 `studio.1`。已施加状态的 overlay:apply、上游完整 check:ts、Bun 冻结依赖安装和 Windows x64 native addon 编译通过。作业、设置、PTY 和交互等 9 个 Runtime 文件共 53 项通过。干净树回放在 B5 单独记录。
- B1 的镜像同步检查、架构、协议包、Client 契约、Client reducer 和 testkit 编译/核心测试通过。Tangent 事件携带来源会话以支持身份切换隔离。扩展读取可指定 scope 以获取对应编辑层的锁定原因。
- B2 的扩展覆盖实测包括项目重启用、全局锁定、YAML 注释保留和全局文件字节不变更。继续快捷键从冷态配置与已挂载 Runtime 读取。独立的冷态偏好及托盘测试 15/15 通过。
- B2 的缓存、提及、资源、作业与 Bridge 投影 9 个测试文件 102 项通过。会话秘密与迁移、本地交接 4 个 Runtime 文件 45 项通过。相关 Desktop 定向测试 104 项通过。Ask、Loop、压缩等 Runtime 定向测试 134 项通过。另验流式图片、延迟步骤摘要与历史回放。通道 `conversation.tool.updated.images` 保留图像顺序和可选尺寸，压缩项以 `nativeMethod` 保留原生方法名。

## Phase 1 交付契约

新能力通过握手协商。`FULL_PARITY_REQUIRED_CAPABILITIES` 沿用旧端基线。带新版细粒度参数的回退，以及带 `agy`、目标目录、范围或 `triggerTurn` 的导入，都在转发前检查扩展能力。旧端收到草稿保留查询时，Facade 就地返回 `{ holding: false }`。其他可选操作缺少能力时返回有中英文解释的 `CAPABILITY_UNAVAILABLE`。

| 模块与接口 | 实际行为与前端对接 |
| --- | --- |
| 提及与作业 | `composer.mentions.read` 接受 `int` 和旧的 `mcp` 别名。已启用能力从 `snapshot.sessionCapabilities` 读取。`resource.read` 支持当前作业树的 `proc://`。`jobs.inspect` 省略 `streamId` 即跟随实时输出，`out` 钉住主输出，其他 ID 钉住对应管道或文件。作业摘要提供 `latestLine`。Desktop 托盘按 Agent 计数。 |
| 缓存、扩展与设置 | `session.cache.get` 反映缺省 5 分钟 TTL 和实际 `keepaliveActive`。回放保留 Spotlight、Shake 等原生压缩方法和 `cold` 标记。`extensions.layers.get/set` 逐层读取来源、锁定原因和有效状态，写回指定 global/project 文件。设置注册表接入本页所列增删项和默认值。 |
| 会话、Ask、秘密与循环 | `session.move` 配合 Desktop `pickDirectory` 更新 cwd 与 Host 工作区归属，空会话静默。`input.continueShortcuts` 可从冷态配置及已挂载 Runtime 读取。Ask 流式预览与最终答复独立，文字、Other、选项备注均支持图片。`secrets.session.list/remove` 面向当前会话临时条目，已有占位符可随受控的分支、分叉与 BTW 继续解析。 |
| 对话与本地交接 | `session.handoff.local.prepare/commit` 先生成本地简报，再以用户确认的文本创建新会话。`display.stepSummaries` 对应持久步骤摘要，流式图片保留顺序与尺寸。`loop.draftHold`、单次 steer 和 Esc 暂停分别维持原循环提示词。重试耗尽汇总为一次错误，`skippedFallbackModels` 给出被排除的模型及可得原因。 |
| Tangent | `tan.start` 可命名。`tan.list/get/followUp/abort` 与 `tan.changed` 使用同一 `tanId`。事件携带所属会话，Client 失去快照基线或切换 Runtime 时清空 `entities.tans`。真实 SDK 在关闭父会话和清空注册表后从磁盘恢复了报告，再向同一 Tangent 追问、取消。主模型调用数为 0。冷恢复探针使用文本模型。 |
| Work Tape 与子代理 | Bash 实际执行的命令、耗时和退出码进入 `programChain`。`activeStep`、Eval helper、等待阶段、后台最终输出和文件变更共用在线与回放投影。Agent 快照包含共享上下文、可得进度和重试倒计时。扩展注册的 Agent/job 保留来源、名称、能力和禁用原因。已测工作中 steer、休眠后追问、取消、历史读取，以及按代理配置 MCP、Skills、缓存覆盖、空闲上限与遗留作业策略。 |
| 回退、分支与历史 | `session.tree.graph/compare` 过滤记账分支，允许模型切换或系统提醒夹在回合中。Host 按 `forkPointId` 加入目录中独有的子会话，按会话 ID 去重。`session.rewind.preview/execute` 支持消息、思考、回复文本及指定工具，保留工具结果，并通过原生两阶段交互处理重开 Ask。目录按追加记录更新 `parentSessionId/rootSessionId/branchCount/branches`，保留安全文件恢复与撤销。 |
| 外部导入 | `session.import.list/preview/execute` 支持 `agy`、当前项目或全局筛选、指定目标 cwd/工作区。导入保留来源中已有的模型、思考级别、图片、压缩和工具记录。Claude `!`、计划和工具结果沿原生 Bash、todo 与工具卡路径投影。定向测试验证导入结束时没有发起模型请求。 |
| 账户与媒体 | Google AI Ultra 排在 Gemini API Key 前，提供 7 天设备绑定元数据、四种供应商状态及有来源的重置时间。`accounts.logout` 按凭据调用原生撤销。`signOutError` 表示远端尚未确认。`equivalentListPriceUsd` 统计当前活动分支中可归属该凭据的回复。Google Search 接地、Nano Banana 3 默认模型、Antigravity CLI 生图/改图及回退均经离线适配器验证。`compat.extraBody` 受大小和结构限制，根级 `fallbackImageCountBudget` 支持 `off`。 |
| 模型目录与搜索 | `models:catalog:generate` 产出版本 `75f214e463cfe0d8`，共 6,503 条，974 条有上游有限 `model.int`。4,821 条有公布费率，1,681 条价格未知，1 条为浮动费率。含长上下文价卡 94 条、分时价卡 12 条。OpenCode Console、Umans AI、Yolo-Auto 与 Inception 的名称或停服日期取自固定目录。`providers.webSearchProviderChoice` 与 Exa `lite/full` 已接入。 |
| 请求与性能诊断 | 无数据帧满 20 秒可主动发布 `snapshot.requestStall`，心跳另计。`diagnostics.request.read` 的 `request/raw-sse/logs` 与 `abortAndRetry` 绑定指定主代理、子代理或 Advisor，支持带游标分段和真实重试回执。`turnLatency` 贯穿在线消息和离线归档。`diagnostics.perf.read/export` 按 UTC 小时从全部卡顿记录求 p95，热点取 CPU 叶子自用时间。脱敏导出登记到发起会话的私密产物库。 |
| 新偏好 | `dev.perfSampling`、`providers.anthropic.dumpRefusals`、`usage.refreshInterval`、`composer.predictionTimeoutMs`、`hindsight.conversationTags`、`browser.relayBrowser` 通过原生设置体系读写。关闭 usage 轮询会更新已运行的凭据库。拒绝报告只在实际写盘后给出私密路径及有界摘要。 |

### 专项回归证据

| 验证范围 | Windows x64 实测 |
| --- | --- |
| B3 | Tangent、扩展与作业 117 项通过。回退、分支与分发 79 项通过。Work Tape 与转录 69 项通过。AGY 与既有导入 46 项通过。Host 策略、归档与目录 49 项通过。POSIX 可执行位恢复 1 项在 Windows 跳过。 |
| B4 供应商 | Studio 账户、媒体、搜索与设置 46 项通过，Host 模型配置及 YAML 回写 149 项通过，上游离线适配器 223 项通过。Unix FIFO 图像输入 1 项在 Windows 跳过。 |
| B4 诊断 | Runtime 诊断与计时 100 项通过，Host、Facade 和 Desktop 78 项通过。用真实临时 SQLite 及私密导出文件验证聚合和脱敏，用本地模型流验证 Agent 与 Advisor 的请求隔离。 |
| 兼容性 | 离线 Bridge 握手 18 项、旧 CLI/循环等既有行为 96 项、九个原生 Worker 的联测 26 个断言通过。已验证新版绑定的会话清理入口、旧端能力降级和私密查询的中英文错误处理。 |

上述各组包含部分相同的测试文件，数量按各次命令分别记录。外部服务实测、macOS/Linux、真实 SSH 和前端三模式 GUI 均在本次本机后端验收范围之外。

### B5 命令与可复核结果

在后端工作树中使用项目盘的构建缓存运行器、Node 24 和 Bun 1.4.4。涉及临时 Git 仓库的用例设置 `GIT_CEILING_DIRECTORIES` 到缓存的临时目录。

| 命令 | 实测结果 |
| --- | --- |
| `node scripts/sync-studio-protocol.mjs`，`npm run protocol:sync:check` | 均 exit 0。86 个镜像文件，961 条声明。另查 43 个 RuntimeView kind 全部进入 Facade 路由，13 个可选能力门控全部已声明且未进入全量对等必需表。 |
| `npm run models:catalog:generate`，`npm run models:catalog:check` | 均 exit 0。固定标签可离线复现 JSON 和 Host 模块的相同内容。 |
| `npm run check -- --only arch` | exit 0。覆盖镜像、接缝导入方向、校验边界与版本命名约束。 |
| `npm run check -- --only studio-protocol --only client-contract --only client --only studio-host --only host-client-api --only desktop` | exit 0。重复 `--only` 现在合并所选目标，依赖闭包只编译一次。日志列出 protocol、client、studio-host、host-client-api 和 desktop 五组核心测试。`client-contract` 只有编译目标。 |
| `npm run check -- --only studio-host --only host-client-api --all` | exit 0。包含会话清理、目录、分支、工作区、私密请求错误及模型持久化回归。 |
| `npm run test:tooling` | exit 0。172 项中 171 项通过，Linux AppImage 的 `unshare` 专属用例在 Windows 跳过。签名及产物身份核对使用正式上游 SHA。 |
| `npm run omp:patches:regen` | exit 0。四份补丁及 `series.json` 由工具生成。还原前逐文件比对 vendor 与仓内 484 个 overlay 文件，之后仅逆向卸载受管补丁及 overlay，确认 vendor 的工作树和索引均干净。 |
| `npm run omp:verify:patches` | 正式 `studio.5` 整轮 exit 0，耗时 22 分 44 秒。从干净 pin 施加 484 个 overlay 文件及 4 组接缝。三种 Python worker 语法、全部上游 TypeScript 包和格式检查通过。上游 lint 有 24 条警告、0 个错误。185 个测试文件报告 1,624 项通过、8 项按条件跳过、0 项失败。最后 CLI `--smoke-test` 返回 `ok`。验证器逆向还原之后，独立检查 `git status --porcelain --untracked-files=all` 为空，HEAD 等于正式标签。随后在干净 vendor 再次运行 `models:catalog:check`，内容复现成功。 |
| Desktop 完整套件 | 按门禁的文件选择和 4 路并发运行 124 个文件，1,114 项通过，12 项按既有条件跳过，0 项失败。原 Windows 登录会话中，映射盘使 PowerShell 偶发在第一条语句前超时。完整复测采用本机权限相同、仅有本地 C/D 卷的临时登录会话，沿用真实 PowerShell、Bun、SSH helper 和原有超时。 |
| RPC 队列与 Worker PTY | `rpc-queued-message.test.ts` 保留 23 个用例与 107 条断言，普通场景共用真实 v2 管道，每例创建独立原生会话。v1 握手和暂停作业各自启动独立进程。定向运行 19.51 秒，乱序复核确认 20 个不同会话 ID、空转录和空队列。PTY 用 Bash 内建命令检查真实 TTY、读取输入和回显，在普通与隔离登录环境的联合回归均为 4/4。工具的 10 秒限额保留。完整重放将两组进程测试前置，覆盖清单仍为 185 个测试文件。 |

正式重放在独立 Windows 登录会话的项目盘缓存中运行，使用 Bun 1.4.4 与 Python 3.14.3。B0 固定上游的提交为 `a48ecd66`，B1 契约为 `50bfb62f`，B2 会话与作业为 `c368c062`，B3 Tangent、回退、Work Tape 与导入为 `fec8deca`，B4 供应商和诊断为 `fa4c5955`。B5 最终受验代码提交为 `ed989c82`。
