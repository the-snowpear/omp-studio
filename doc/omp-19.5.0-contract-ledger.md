# OMP 19.5.0 上游契约台账

本表服务于 `doc/omp-19.5.0-execution-plan.md` §2 的前后端对接。源码证据均以正式标签的 Git 对象为准。下表中的 Bridge 名称来自执行计划，不能据此判断某个 Runtime 已在握手中声明能力。启用条件与行为验收仍由 B1–B5 和集成阶段记录。

| 核查项 | 19.4.3 → 19.5.0 |
| --- | --- |
| 上游提交 | `95ebe3e61da61c2d6e1bfaee8e95f604db5312f0` → `a5f826f1852f60006122faf97da8a784dee50396` |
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

`disabledExtensions` 配置 ID 保留。旧名 `cfgDisabledExtensions` 现在是组合读取器，计算禁用列表扣除显式启用列表后的有效值。两张原始表的句柄为 `cfgDisabledExtensionList` 和 `cfgEnabledExtensions`，均按 append 合并。层来源除 global/project 外还可能有 `--config` overlay。计划中的 `ExtensionConfigLayer` 尚不能无损表示 overlay；B1 需保留该来源，I1 补齐显示。B0 类型检查需覆盖静态导入和旧句柄写入，I1 用真实注册表复核设置预览、文案及已配置用户值。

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

下列各行均为 B0 源码核查及交接项。面向旧 Runtime 的降级继续按执行计划 §2.1 的能力门控；各项的协议镜像、Host 路由、Runtime 行为与真实 Bridge 探针尚待相应阶段给出证据。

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
- `models-config-schema-bundle.ts` 将 `fallbackImageCountBudget` 定义在 **models.yml 根层**。上游默认 5，允许正整数或 `"off"`。它不同于每模型的 `imageCountBudget`。根配置读取对应 `ModelConfigReadModel.fallbackImageCountBudget`。`ModelOverridePatch.extraBody` 对应 YAML 的 `compat.extraBody`；上游 OpenAI 图像适配器直接读取模型配置，媒体目录用 `extraBodySupported` 表示是否支持。配置写入、实际图像分发和其他 B4 行为仍待验证。

## 验证记录

本次已完成两个标签的固定提交、设置声明及动态 ID、类型和导出的静态比对。B0 的依赖安装、四份接缝重放与 regen、vendor 类型检查应记录命令与退出状态；B1–B5 的协议生成和行为测试、I1 的真实配置与图表、Canary 与外部供应商验证需使用各自阶段的独立证据。静态核查不作为这些门禁的通过记录。

### 已运行的后端检查

- B0 正式标签解引用为 `a5f826f1852f60006122faf97da8a784dee50396`。四份接缝经 regen 生成 `studio.1`。已施加状态的 overlay:apply、上游完整 check:ts、Bun 冻结依赖安装和 Windows x64 native addon 编译通过。作业、设置、PTY 和交互等 9 个 Runtime 文件共 53 项通过。干净树回放在 B5 单独记录。
- B1 的镜像同步检查、架构、协议包、Client 契约、Client reducer 和 testkit 编译/核心测试通过。Tangent 事件携带来源会话以支持身份切换隔离。扩展读取可指定 scope 以获取对应编辑层的锁定原因。
- B2 的扩展覆盖实测包括项目重启用、全局锁定、YAML 注释保留和全局文件字节不变更。继续快捷键从冷态配置与已挂载 Runtime 读取。独立的冷态偏好及托盘测试 15/15 通过。
- B2 的缓存、提及、资源、作业与 Bridge 投影 9 个测试文件 102 项通过。会话秘密与迁移、本地交接 4 个 Runtime 文件 45 项通过。相关 Desktop 定向测试 104 项通过。Ask、Loop、压缩等 Runtime 定向测试 134 项通过。另验流式图片、延迟步骤摘要与历史回放。通道 `conversation.tool.updated.images` 保留图像顺序和可选尺寸，压缩项以 `nativeMethod` 保留原生方法名。
