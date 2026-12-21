# 对话工具链与投影解析架构升级技术设计文档（v1.2.5）

> **阅读提示**　Phase A–C 和 Phase D 的参数预览已落地。下文保留 v1.2.5 设计时的版本与门禁，`studio.28` 的计划评审、文件变更和执行边界见[现行工具链](README.md#tools)。

- **版本与状态**　`v1.2.5` 已纳入第六轮复审的 3 项 P1 与 1 项 P2。保留四阶段路线、11 个领域适配器和既定视觉方案。实测结果来自下列代码基线，`studio.26` 仍待 Phase B 验收后冻结。
- **代码基线**：`feat/conversation-content` 提交 `e4d9cf27`（已合流桌面响应线阶段 A–C 与内容解析线 Phase 0–5），上游 OMP Runtime 固定为 `v19.5.0-studio.25`
- **适用范围**：OMP Studio 桌面端（Windows / macOS / Linux）、Web UI、SSH 与 WSL 远程会话的全部工具调用解析/视觉呈现、工具链折叠与运行态反馈、实时/持久/冷归档三路对话投影、工具流式日志与大块结构化展开
- **关联架构文档（四线合一体系）**：
  - 线 1 · 桌面响应架构：[`studio-responsiveness-architecture.md`](studio-responsiveness-architecture.md)（v1.2.1 · 独立 Host、`traffic.ts` 三车道流控、`turn.submit` v3 `clientSubmissionId` 与崩溃重连）
  - 线 2 · 对话内容架构：[`conversation-content-architecture.md`](conversation-content-architecture.md)（v3.1 · `transcript-budget.ts`、`session.transcript.readBlock`、`DeferredProjectionStore`、`apps/renderer/src/content/`、Shiki ES Worker、`OmpResourceChip`、`ContentPolicy`）
  - 线 3 · 左侧对话目录架构：[`sidebar-directory-architecture.md`](sidebar-directory-architecture.md)（**v1.2** · `SessionCatalogIndex` + 可选重建 `node:sqlite` Worker、`history.directoryIndex` / `history.directoryDetails`、有界不可变 `snapshotId` + `workspaceRevision`/`detailsRevision`、每逻辑连接 Opt-in `history.changed`、`(authorityId, authorityEpoch, connectionGeneration)` 身份栅栏，零 Overlay 改动）
  - 视觉基线与双线合并基线：[`streaming-visual-spec.md`](../../../doc/streaming-visual-spec.md)、[`architecture-integration-plan.md`](architecture-integration-plan.md)（本设计第 3、7、10 节给出与正文视觉统一及向四线并行合龙演进的完整方案）

> [!IMPORTANT]
> **v1.2.5 实施与协议冻结条件**
>
> | 决策点 | 必须满足的通过条件 |
> | --- | --- |
> | **Phase A 合入（可立即开工）** | 非 MCP 正文与状态恢复通过（旧端包装工具详情不完整时保持安全摘要不自动拉取）；Plan 提取保持 `details.planContent` 与计划文件优先（过 `PlanSaveAndQuit`）；**占位仅供显示不参与 `append` 拼接**（修复旧端首个 `append` 拼出 `startedprogress`）；工具先完成、消息后持久化期间保留终态直到折入；兄弟 `ToolView` 最小稳定化随测试同阶段合入。 |
> | **开放 MCP 历史正文、展开及复制** | 压帧前固化来源与公开范围（以 `lsp.ts:29` `serverName` 作反例）；覆盖上游预裁剪与公开附件守卫；**逐片按当次来源校验投影保证**（拦截同版非零偏移换源，同步处理缓存命中与已开 `TranscriptDocument` 失效）；禁用正文自动 `<img>`，内联图仅来自单一受预算媒体槽。 |
> | **冻结 Phase B 协议（`studio.26`）** | §5.1 的调用身份贯穿上游持久化、实时事件、主/子会话重读、Host 与 Store，覆盖跨轮回放、早到终态、仅状态保底、显式空串和占位隔离。`shell.view.read/release` 按所属调用定位。§8 分别验证 5 组事件顺序与 5 组磁盘重开，含两个 ID 同时复用和 256/257 字符边界。延迟字段既要撤销旧占位，也要保护未落盘的新结果。§5.4 的参数原样证明须覆盖上游转换和全文回读。保留用户原始块序列、去媒体后 512 B 计费与 `changesSummary` 来源去重。 |
> | **Phase C / D 接入** | Phase C 让测试面板、工具卡、虚拟列表定位与独立折叠共用同一调用身份。展开、复制与 Changes 消费已冻结的公开投影。仅满足 §5.4 原样证明和 §7.3 操作条件时才允许预填独立草稿。Phase D 重跑另需通过 §10.1 全部守卫。 |

---

## 1. 背景、源码实证根因与重构边界

### 1.1 四大类缺陷的源码实证与实测校准

基于对 `feat/conversation-content`（`e4d9cf27`）生产源码、上游 `omp-patch/vendor/oh-my-pi/packages/coding-agent/src/tools/`（v19.5.0）、既有测试与 4 组真实复现实验的核验，当前工具链与投影层的截断、内容丢失、漏解析和显示错乱集中在四个结构性断层：

| 断层类别 | 源码实证坐标、实测数据与根因 | 用户可感知的实际 Bug |
| --- | --- | --- |
| **一、输出读取断层与 `toolFields()` 双重缺陷** | ① [`toolMeta.ts:266-284`](https://github.com/the-snowpear/omp-studio/blob/e4d9cf27eb9600a0bfb328244d21ffce0bb0489a/apps/renderer/src/conversation/toolMeta.ts#L266-L284) 仅读取 `tool.output ?? xdevOutput(xdevInner)`，**遗漏 `tool.result?.output`**；且 [`ReadBody:514`](../../../apps/renderer/src/conversation/ToolBody.tsx)、[`GrepBody:937`](../../../apps/renderer/src/conversation/ToolBody.tsx)、`GlobBody`、[`BatchChain.tsx:295`](../../../apps/renderer/src/conversation/BatchChain.tsx)（`Think`）、`askAnswer` 与 [`ConvoTranscript.tsx:203`](../../../apps/renderer/src/conversation/ConvoTranscript.tsx)（plan 提取）也直接读 `tool.output` 或 `toolFields()`；回合结束经 [`conversationStore.ts:668`](../../../apps/renderer/src/conversation/conversationStore.ts) `closeTurn()` 清空 `liveTools` 或重开历史/冷归档后 `tool.output` 恒为 `undefined`。<br/>② **后台占位反向倒挂**：按 [`conversationStore.test.ts:184-208`](../../../apps/renderer/src/conversation/conversationStore.test.ts) 与 [`conversationViewModel.ts:190`](../../../apps/renderer/src/conversation/conversationViewModel.ts)，运行中的后台作业可同时持有占位 `tool.result.output = "started"` 与实时流 `tool.output = "build progress"`——若机械优先读 `tool.result?.output` 反而会在运行期倒挂显示旧占位 `"started"`。<br/>③ [`toolMeta.ts:273`](https://github.com/the-snowpear/omp-studio/blob/e4d9cf27eb9600a0bfb328244d21ffce0bb0489a/apps/renderer/src/conversation/toolMeta.ts#L273) 以 `{ ...data, ...args }` 合并，入参同名键反向覆写执行结果；非 `xdev` 不生成 `merged.args`，导致 [`ToolBody.tsx:1949`](../../../apps/renderer/src/conversation/ToolBody.tsx) `McpBody` 恒显 `{}`；[`ToolBody.tsx:2008`](../../../apps/renderer/src/conversation/ToolBody.tsx) 末级兜底见 `fields.summary` 即短接吞掉 `Args` 与 `Output`。 | `DefaultBody`、`McpBody`、`ReadBody`/`EditBody`/`GrepBody`/`GlobBody`/`WebSearchBody` 兜底、`DocumentationBody`、`DebugBody`、`LspBody`、`InspectBody`、`BrowserBody`、`ComputerBody`、`GenerateImageBody`、`ManageSkillBody`、`GithubBody`、`askAnswer` 等十余类工具在**流式跑完瞬间正常、回合结束或重开历史后正文瞬间变空**；非 `xdev` MCP 入参恒为空 `{}`。 |
| **二、上游 OMP v19.5.0 工具契约大面积漂移（43 项工具审计）** | 对照 [`builtin-names.ts`](https://github.com/can1357/oh-my-pi/blob/a5f826f1852f60006122faf97da8a784dee50396/packages/coding-agent/src/tools/builtin-names.ts)（30 内置 + 3 隐藏）、[`special-tools.ts`](https://github.com/can1357/oh-my-pi/blob/a5f826f1852f60006122faf97da8a784dee50396/packages/coding-agent/src/tools/special-tools.ts)（4 特殊）与 6 项扩展/媒体工具（共 43 项）及 [`tools/details/*.ts`](https://github.com/can1357/oh-my-pi/tree/a5f826f1852f60006122faf97da8a784dee50396/packages/coding-agent/src/tools/details)，大量卡片按早期 [`nativeToolGallery.ts`](../../../apps/renderer/src/preview/nativeToolGallery.ts) 自造字段编写：<br/>• `ast_edit`：上游 `totalReplacements`/`filesTouched`/`fileReplacements`/`displayContent`/`applied` vs 卡片读 `changes`/`replacements`/`filesChanged`；且 [`ast-edit.ts:454,541`](https://github.com/can1357/oh-my-pi/blob/a5f826f1852f60006122faf97da8a784dee50396/packages/coding-agent/src/tools/ast-edit.ts) 支持 `applied: false` 预览与 `isError: true` 部分落盘，需经 [`resolve.ts:70,127`](https://github.com/can1357/oh-my-pi/blob/a5f826f1852f60006122faf97da8a784dee50396/packages/coding-agent/src/tools/resolve.ts) `sourceResultDetails` 确认；<br/>• `vibe`：上游 `screens: VibeScreenSnapshot[]` vs `VibeBody` 读 `sessions`/`.status`/`.tool`/`.elapsed`；<br/>• `recall`/`reflect`/`retain`：上游正文在 `content[0].text`、`retain` 详情 `{ count }` 且入参 `items` 为对象数组 vs 卡片读 `excerpts`/`answer`/`stored`/字符串数组；<br/>• `debug`：上游 `snapshot` 为 `DebugSessionSnapshot` 对象 vs `DebugBody` 调 `jsonString(fields.snapshot)`；<br/>• `resolve`/`reject`：上游 `action: "apply" \| "discard"` + `reject` 独立命令 vs `ResolveBody` 写死 `action === "accept"` 且缺 `reject` 注册；<br/>• `goal`：上游嵌套 `goal: { objective, status, tokenBudget, tokensUsed }` + `remainingTokens` + `completionBudgetReport` vs `GoalBody` 读扁平键且被误脱敏；<br/>• `mcp`：上游 [`mcp/tool-bridge.ts:415-443`](https://github.com/can1357/oh-my-pi/blob/a5f826f1852f60006122faf97da8a784dee50396/packages/coding-agent/src/mcp/tool-bridge.ts) 同时产出格式化 `content[]`、`details.rawContent`（含图像/音频 `data`、嵌入 `resource.blob`）与 `details.structuredContent`，当前前端完全忽略且后端多副本净化未统一；<br/>• `proc://`/`cfg://`/`agent://`：上游嵌套在 `details.proc`/`details.cfg`/`details.message` vs 卡片顶层查找且 `toolKind` 未路由 `cfg://`；<br/>• `write`/`edit`/`read`/`grep`/`ast_grep`/`task`/`computer`：`write` 漏 `madeExecutable` 与 `diagnostics`；`edit` 卡片复用变更过滤 [`appliedEditResults:1178`](https://github.com/the-snowpear/omp-studio/blob/e4d9cf27eb9600a0bfb328244d21ffce0bb0489a/apps/renderer/src/conversation/toolMeta.ts#L1178) 导致失败文件从卡片消失（但 Changes 统计必须继续排除失败文件）；`read` 忽略跳段 `displayContent.lineNumbers`/对象 `summary`/`conflictCount`；`grep` 仅暴露 `fileCount`/`fileMatches`（仅 `ast_grep` 有 `filesSearched`）；[`collectAgents:1766`](https://github.com/the-snowpear/omp-studio/blob/e4d9cf27eb9600a0bfb328244d21ffce0bb0489a/apps/renderer/src/conversation/toolMeta.ts#L1766) 缺 `status` 默认 `"done"` 且 [`batchSummary:1649`](https://github.com/the-snowpear/omp-studio/blob/e4d9cf27eb9600a0bfb328244d21ffce0bb0489a/apps/renderer/src/conversation/toolMeta.ts#L1649) 读 `fields.agents`；[`ComputerBody:1499`](../../../apps/renderer/src/conversation/ToolBody.tsx) 漏接 `ComputerPreludeDetails`；<br/>• [`OutputMeta`](https://github.com/can1357/oh-my-pi/blob/a5f826f1852f60006122faf97da8a784dee50396/packages/coding-agent/src/tools/output-meta-format.ts) 全工具仅 `BashBody` 读取，且缺失 `artifactElidedBytes`/`headRange`/`tailRange`/`pagedSource` 字段。 | 真实会话中 `ast_edit`/`vibe`/`reflect`/`retain` 展开后主体全空；`recall` 命中多条仍误报 `"0 matches"`；已应用的 `resolve` 全部标红为 `Discard`；`goal` 预算数字变 `"[redacted]"`；多文件 `edit` 部分失败时失败文件从卡片消失；失败/中止子代理误显 `Done`；`grep` 失去行级高亮跳转；`read` 非连续读取行号错乱；MCP 二进制副本与敏感字段存在跨副本泄露风险。 |
| **三、三套并行投影链路与事件管线漂移** | Runtime 实时投影（[`conversation-live-projector.ts`](../../../omp-patch/overlay/packages/coding-agent/src/studio/services/conversation-live-projector.ts)，1,676 行）、Runtime 持久投影（[`session-transcript-service.ts`](../../../omp-patch/overlay/packages/coding-agent/src/studio/services/session-transcript-service.ts)，1,006 行）与 Host 冷归档读取（[`session-archive-reader.ts`](../../../packages/studio-host/src/session-archive-reader.ts)，2,037 行）明显分裂：<br/>① 冷归档 [`projectToolResult:1916-1965`](../../../packages/studio-host/src/session-archive-reader.ts) 丢弃全部工具图片与 `computerFrame`，只留 `omitted: "image"`；<br/>② 冷归档缺失 `richText`/`atomReferences` 投影，仅有一条 `<model agent="m1"/>` 正则（`L1761`）；<br/>③ `!/$` 执行链路：[`bridge-dispatcher.ts:778`](../../../omp-patch/overlay/packages/coding-agent/src/studio/bridge-dispatcher.ts) `session.execute` 在空闲时直接写盘无 `onRecorded`，且 [`conversation-visibility.ts`](https://github.com/the-snowpear/omp-studio/blob/e4d9cf27eb9600a0bfb328244d21ffce0bb0489a/omp-patch/overlay/packages/coding-agent/src/studio/services/conversation-visibility.ts) 遗漏 `bashExecution`/`pythonExecution`；<br/>④ 冷归档 [`applyArchiveJobResults:1638-1662`](../../../packages/studio-host/src/session-archive-reader.ts) 不降级悬空 `async.state === "running"` 为 `"unknown"`；<br/>⑤ 后台 [`conversation-coalescer.ts:4-16,209-217`](../../../packages/studio-host/src/conversation-coalescer.ts) 与超限拆分 [`conversation-live-projector.ts:1606`](../../../omp-patch/overlay/packages/coding-agent/src/studio/services/conversation-live-projector.ts) 丢弃 `workTape`/`images`/`askPreview`/`replies`/`progress`，前端 [`conversationStore.ts:498-513`](../../../apps/renderer/src/conversation/conversationStore.ts) 丢弃实时 `workTape`；<br/>⑥ `conversationRedactKey()` 白名单仅 8 项且在 [`conversation.ts:430-441`](../../../packages/studio-protocol/src/contracts/conversation.ts) 与 Overlay [`conversation-protocol.ts:78-89`](../../../omp-patch/overlay/packages/coding-agent/src/studio/conversation-protocol.ts) 手工复制两份，既误杀 `tokenBudget`/`tokensUsed` 又缺少值类型守卫；<br/>⑦ 实时用户消息投影 [`conversation-live-projector.ts:1208-1226`](../../../omp-patch/overlay/packages/coding-agent/src/studio/services/conversation-live-projector.ts) 把 `text("one") → image → text("two")` 合并成单块 `"onetwo"` 并跳过 `image` 块，与持久/归档 3 块下标错位。 | 冷打开历史会话时，所有工具截图、`computerFrame` 预览与用户消息胶囊丢失，未完结后台任务永转圈；切后台切回或大更新拆分时丢 `workTape`/截图/Ask 预览；`goal`/`web_search` 数值变 `"[redacted]"`；实时/持久块下标不一致影响 `relocate` 精确定位。 |
| **四、高频流式传输放大、媒体帧挤出与四类 `readBlock` 封锁** | ① **实测校准的流式双问题**：<br/>• **高频 Bash 路径（重复传输放大）**：上游 [`OutputSink.preview()`](https://github.com/can1357/oh-my-pi/blob/a5f826f1852f60006122faf97da8a784dee50396/packages/coding-agent/src/tools/streaming-output.ts)（`L1580-1625`）默认采用 ~50 KiB 滚动预览窗并保留 20 KiB 固定头 + 动态省略标记 + 滚动尾。实测向 `e4d9cf27` 真实 `OutputSink` + `ConversationLiveProjector` 每次写入 4 KiB、总计 1 MiB，产生 **256 次更新、245 次整窗 `replace`、累计输出 11.9 MiB（11.9× 放大）**（但最新日志正常更新）；<br/>• **单调追加工具路径（> 256 KiB 冻结）**：不走滚动窗的流式输出超过 `TEXT_BLOCK_MAX_BYTES`（256 KiB）后，Runtime 与 Host [`ReplayTextBuffer`](../../../packages/studio-host/src/replay-text-buffer.ts) 留头裁尾，与前端 [`ToolOutputTail`](../../../apps/renderer/src/conversation/toolOutputTail.ts) 留尾裁头方向冲突。<br/>② **媒体预算无保护被整轮正文挤出**：实测 250 KiB 结构化 `data` 附带 1 张小 PNG，同轮加入 800 KiB 用户正文后，`fitTranscriptFrame()` 直接把整张图挤丢（历史页图片数从 `1 → 0`），前端拿到首帧时已无图可保。<br/>③ **四类 `readBlock` 封锁**：[`transcript-budget.ts:45-53,181-189`](../../../packages/studio-protocol/src/contracts/transcript-budget.ts) 遇已有局部 `omissions`（局部脱敏、深层非 JSON、单张超限图）或 `data.media` 数组即返回 `undefined`，锁死整块延迟展开；且现有单测 `session-archive-reader.test.ts:566` 与 `studio-session-transcript-service.test.ts:929` 显式断言小脱敏对象不可 `readBlock` 重定位。<br/>④ **兄弟 `ToolView` 身份抖动 + 展示层静默截断**：[`buildPersistedTimelineRow`](../../../apps/renderer/src/conversation/conversationViewModel.ts)（`L283`）在同消息仅工具 A 更新时仍为兄弟工具 B 构造新 `ToolView` 引用（单靠 `WeakMap<ToolView, ...>` 无法防重算）；`BashBody:726` 丢 `truncated`、`FindBody`/`CoordinationBody`/`MediaList` 静默 `.slice()`；[`shrinkToBudget()`](../../../omp-patch/overlay/packages/coding-agent/src/studio/services/conversation-sanitizer.ts)（`L230-254`）超限抹空启动 `arguments`。 | 高频 Bash 构造成倍 Bridge/IPC 传输与渲染压力；超 256 KiB 单调流画面冻结；长对话中附带图片的结构化结果被帧预算静默丢图或锁死展开；工具卡展开条只在上方叠裸 `<pre>`，无法还原结构化代码/Diff/Grep 树。 |

> **核验确认单块入口已接通的路径**：[`ConversationItemView.tsx:863-865`](../../../apps/renderer/src/conversation/ConversationItemView.tsx) 已将**单块用户消息**正文接通 `<TruncatedBlockBar>`（多块用户消息需在 `ViewModel` 保留不可变块序列并按 `blockIndex` 原位合并，见 §5.4）；[`conversationStore.ts:700-983`](../../../apps/renderer/src/conversation/conversationStore.ts) 尾部发布、回收与 `clientSubmissionId` 精确对账链路健康，无需推倒重写。

### 1.2 架构边界：坚决保留什么 vs. 精准重构什么

```mermaid
flowchart LR
  subgraph KEEP["坚决保留：已验证达标的外壳与底座"]
    K1["apps/renderer/src/content/*<br/>词法优先增量解析 / Shiki ES Worker / 10 类 ContentPolicy / sourceMap"]
    K2["时间线虚拟化与切换稳态壳<br/>ConversationVirtualList / ConvoTranscript / ConversationPane / conversationEngine"]
    K3["预算与回读骨架<br/>transcript-budget 5级收敛 / DeferredProjectionStore / useBlockRead / ExpandedBlocksCache / TranscriptDocument"]
    K4["归档 I/O 与事件主干<br/>session-archive-reader 句柄续读 / ConversationStore 2000行·24MiB 红线 / clientSubmissionId 对账"]
    K5["工具专项原语组件<br/>ShellView / WorkTapeDetailsView / ActionsSteps / textChunks / OmpResourceChip / ImageView"]
  end

  subgraph REWRITE["精准重构：工具链与投影解析四支柱"]
    P1["支柱一 · 共享权威投影核 + 单一 MCP 净化投影<br/>contracts/transcript-projection.ts + 值类型守卫白名单单点镜像"]
    P2["支柱二 · 两类流式传输治理 + 媒体预算保护 + 净化/延迟解耦<br/>+ WorkTape 整组替换 + 固定槽位原地结构化展开"]
    P3["支柱三 · NormalizedToolEnvelope + 11 域纯/视图分离适配体系<br/>稳定兄弟 ToolView 身份 + 43 工具对齐 + 卡片/Changes 边界隔离"]
    P4["支柱四 · 5 层契约与实测验证矩阵<br/>真实上游 details 驱动 + nativeToolGallery v19.5.0 升级"]
  end

  P1 --> K3
  P1 --> K4
  P2 --> K3
  P2 --> K4
  P3 --> K1
  P3 --> K5
  P3 --> K2
  P4 -.-> P1
  P4 -.-> P3
```

**严守仓库工程铁律（对齐 [`AGENTS.md`](../../../AGENTS.md) 与 [`scripts/architecture.test.mjs`](../../../scripts/architecture.test.mjs)）**：
- **唯一输入校验、不写输出校验器**：`packages/studio-protocol/src/contracts/` 严禁 `throw`（不在 `CONTRACTS_THAT_MAY_THROW` 白名单内），全仓库严禁 `validate*Result` / `validate*Event`；
- **零 Node / React 越界**：`packages/studio-protocol/src/contracts/transcript-projection.ts` 零 `node:*`（如 `os`/`path`）、零 React 依赖；`apps/renderer/src/conversation/tools/extractChanges.ts` 等纯数据提取模块零 React 依赖，确保 `sessionDiff.ts` / `turnChanges.ts` 绝不拉入 React 组件树；
- **单一预览开关与双语热切**：严格遵守 `PREVIEW_MODE_SWITCH_ENABLED` 与 `usePreviewMode()`（含 `marks === false` 隐藏全部演示标记），所有新增用户可见文案成对补齐 `zh.ts`/`en.ts` 并支持 `zh → en → zh` 同页无状态丢失切换；
- **动效规则合规**：任何新增样式不得写字面时长、裸曲线、`transition: all` 或自建 `prefers-reduced-motion`，必须通过 `scripts/check-renderer-motion.mjs`。

---

## 2. 产品体验、视觉交互与契约验收基线

### 2.1 数据解析、安全与链路契约基线

以下 8 项契约作为后端投影、流式传输、安全净化与前端解析的验收基线：

1. **终态同构与实时过渡准确**：同一工具调用在**运行中（含后台占位 `started` 与实时流 `build progress` 共存）**、**回合结束/在线历史（Runtime Transcript）**与**本机离线冷归档（Host Archive）**下，输出正文、结构化卡片、工具截图、`computerFrame`、用户胶囊、`atomReferences`、后台作业状态与用户多块下标保持一致——彻底根除“跑完还在、关轮/重开变空”“后台占位倒挂显示旧日志”“离线丢图/永转圈”。
2. **43 项工具与完整 `OutputMeta` 真实契约全对齐**：所有 OMP v19.5.0 内置、隐藏、特殊与扩展工具均按真实 `ToolDetails` 结构渲染；所有工具共享统一的 `OutputMeta` 页脚（含 `artifactElidedBytes`/`headRange`/`tailRange`/`pagedSource: true`、列截断 `artifactElidedBytes`/`selectorBase`、Bash `outputIncomplete`、过滤压缩、LSP 诊断折叠与可点击 `artifact://` 资源芯片），并如实区分五类截断语义：**展开公开投影 / 打开完整日志 / 查看首尾样本 / 来源分页 / 采集不完整**。
3. **单一净化公开投影与严守安全边界**：
   - **MCP 多副本统一净化与原子交付**：首帧、`DeferredProjectionStore`、`readBlock`、`relocate`、复制与 `ExpandedBlocksCache` 全部只服务**同一份已净化的公开投影**，同时覆盖直接调用与 Bash 嵌套 `toolCommands[].inner`、多段拆分的 `{ result: [...] }` 文本与 `rawContent[].text`；内联图仅允许在受预算媒体槽中存在一份，绝不跨通道重复或泄漏音频/`resource.blob`；Phase A 暂不扩大未确认净化的 MCP 正文展示，旧端与通用兜底遵循同一保守降级约定；
   - **值类型守卫脱敏白名单**：用量键白名单仅放行有限非负数字（及纯数字用量对象），绝不放行字符串凭证；
   - **Bash 命令与草稿隔离**。Phase C 允许复制可公开的命令。仅当 §5.4 的原样证明成立且未被策略阻止或重定向时，才可预填到独立可编辑草稿，确认前不接触 PTY。缺少证明时禁用预填及 Phase D 重跑。
   - **权限与命名空间隔离**：内部资源统一经 `OmpResourceChip` + `InternalResourceRouter` 路由；MCP 来源文本/Markdown 统一使用禁用内部资源与本地文件探测的受限 `ContentPolicy`（`files: false, resources: "none"`）或纯文本，仅受信投影签出的内部字段可进入内部路由；GitHub/GitLab 使用 `preset="forge-content"`、其他工具 Markdown 使用 `preset="tool-output"`；外链图片经 `ImageView` 零自动网络请求；`omissions` 的 `state: "redacted"` 编译期 `ref?: never` 不变量绝不放宽。
4. **媒体预算防挤出与工具卡原地结构化展开**：帧预算前置预留轻量 `mediaSummary`/`computerFrame` 引用预算，杜绝同轮大正文静默丢图；字段级净化标注与整字段不可用解耦，保证大公开对象（含局部脱敏、深层非 JSON 或 `media`）均正常签发可恢复 `DeferredContentRef`；省略条归位至主体底缘，点击展开（`<= 256 KiB`）原地还原结构化视图，超大内容（`> 256 KiB`）无缝进入 `TranscriptDocument` 分页浮窗。
5. **两类流式生产者分治与无损 `WorkTape`**：单调追加流走 O(delta) 增量发送不冻结；滚动预览快照（如 Bash `OutputSink.preview()`）走节流有界 `replace` + 末帧必达，显著抑制 11.9× 传输放大；`presentation: "reply"` 保持留头不进尾窗；`WorkTape` 全链路按「纯文本更新保留、带载荷更新整组替换」合并，确保等待状态结束后准确清除。
6. **展示尝试与落盘变更严格隔离**：工具卡完整展示所有尝试、预览与失败文件详情；Changes 统计与会话 Diff 仅由纯非 React 提取器统计已确认落盘的修改，绝不把失败文件、空 `perFileResults` 伪回退或 `ast_edit` 未确认预览（`applied: false`）计入变更。
7. **诚实恢复边界与最小历史兼容**：明确区分「同 Host 切后台回放」「Host/Runtime 崩溃重建」「本机冷归档」「SSH/WSL 离线目录缓存」四类恢复能力，不虚构未落盘日志或离线远端正文恢复；仅保留有注释的最小旧 JSONL 回退分支，并将 `nativeToolGallery.ts` 升级为真实 v19.5.0 契约。
8. **性能零回退**：保持 `npm run perf:streaming` 24 项全部通过（收尾 p95 `<= 32 ms`、已封口块重挂载 `= 0`、工具交替跟底偏差 `= 0 px`），并稳定兄弟 `ToolView` 对象身份，新增工具卡展开锚定与流式带宽回归门禁。

### 2.2 已锁定的工具链视觉样式与交互体验规格（产品设计定稿）

在完整保留既有品牌基因（低噪折叠链、奇偶轮次双色左侧竖线、双轴文件图标与路径滚读、子代理悬浮预览卡）的基础上，锁定以下 **6 项视觉与交互升级规格**，彻底消除与新版正文 [`content.css`](../../../apps/renderer/src/content/content.css) 之间的视觉断代：

1. **行动工具轻容器 + 统一顶栏，思考卡保持安静区分**：
   - 所有行动工具展开后，统一采用与新版正文代码块（`.md-code`）同源的**轻容器包裹**（`--surface` / `--code-bg` 浅底 + `1px solid var(--border)` 细边框 + `--r-6`/`--r-8` 圆角 + `30–32px` `--surface-2` 紧凑顶栏）；
   - **思考卡（Think）不套实边框容器**，保留其更安静的「细左竖线 + 柔和浅灰字」内部推理层次以与行动工具拉开区分，但在顶部补齐「思考耗时 + 一键复制 + 展开更高/独立浮窗」。
2. **出错工具保留全行红行头 + 展开顶部错误摘要条**：
   - 完整保留既有 `.tl-row.is-error` 的**全行红**高辨识度提示（图标、工具名与路径细节全红）；
   - 展开后卡片顶部优先呈现紧凑的**红色错误摘要条**（拎出退出码、首行报错、Edit 拒绝类型或策略拦截原因），不再让用户翻到底部 200 行日志里找报错根因。
3. **舒适限高 + 一键拉大/独立浮窗，消灭 220px 邮票盒与盒中盒嵌套滚动**：
   - 主内容区默认舒适上限提升至 **`280–320px`**（不再把 JSON 死锁在 `180px`），短内容自然撑开零滚动条，超出底缘加柔和渐隐遮罩；
   - 顶栏统一提供**一键复制**、**自动折行切换**、**展开更高（`65vh`）/ 恢复紧凑**与**独立浮窗查看**（同时打通后端 `DeferredContentRef` 分页浮窗与本地内存长输出只读浮窗）；
   - 解除 Bash `.tc-shell` 对「输出 + Shell 回放 + WorkTape」的 220px 捆绑：WorkTape 默认折叠为单行胶囊，彻底消除三层细滚动条互抢。
4. **折叠态异常永不隐身 + 运行态行头活体反馈**：
   - 多步折叠摘要行（`.batch-sum`）补齐**显式展开箭头**，并在链内存在失败、LSP 编译报错、策略拦截/拒绝或未展开截断时展示清晰的**红/琥珀色微角标**；
   - 运行中单步工具行头透出**实时子阶段**（源自 `workTape` / `progress` / `task` 进度）与**动态已耗时**（基于 `startedAt` 的 1s 独立叶子组件，零父卡重渲染）。
5. **全量中文化标签，消灭裸英文 `<Kv>` 流水账**：
   - 替换全部 30 处未本地化英文技术键名（如 `cwd` / `elided lines` / `filesSearched` / `stored` / `args` / `result`），成对维护 `zh.ts`/`en.ts` 词条；与行头重复的字段不在卡片内重复堆砌。
6. **四大高频专属工具卡视觉拉满（兼顾安全护栏）**：
   - **Bash 终端卡**：`$ command` 吸顶锁定永不滚丢（带语法高亮与独立复制命令按钮）、退出码与耗时上移至顶栏、提供安全的「预填至独立可编辑终端草稿（未连 PTY、不自动执行；旧端无完整性标识时禁用）」入口（受控直接重跑归入 Phase D）、显式截断/省略/采集不完整提示条与 `artifact://` 资源芯片直达；
   - **Edit / Write / AST Edit 卡**：行内字符级/词级差异高亮（在红绿行底上叠加强调色）、多文件含失败文件独立红底分栏（失败文件仅作卡片展示，绝不计入 Changes）、`ast_edit` 预览态显式标明「待确认预览」、写/改后 LSP 诊断自动折叠挂载于底栏；
   - **Grep / AST Grep / Find 搜索卡**：`displayContent` 还原带 Shiki 语法高亮与点行号跳转的分组匹配树、**仅在具备可靠命中偏移区间时**围绕首个命中词居中裁切上下文（否则保留原行与点击跳转）、准确区分 `Grep` 命中文件数与 `AST Grep` 扫描文件数、显式「显示剩余 N 项」本地展开；
   - **MCP 与 Forge 卡**：MCP 优先用结构化 `serverName`/`mcpToolName` 拆出 `[server]` 徽章 + 工具名（无结构化字段时原样展示，不按 `_` 猜测），按「可折叠入参 → 正文/结构化树 → 多模态/安全资源芯片」三层排布；GitHub/GitLab 统一使用 `preset="forge-content"` 渲染 Markdown 正文。

---

## 3. 与既有三大架构升级的有机融合设计（四线合一）

本轮重构与桌面响应线（线 1）、对话内容线（线 2）、左侧对话目录线（线 3，已升级至 `v1.2`）共同构成四线协同底座：

```mermaid
flowchart TB
  subgraph L1["线 1 · 桌面响应架构 (studio-responsiveness · 已落地)"]
    R1["独立 Host + traffic.ts 三车道<br/>(control / normal / bulk)"]
    R2["Outbox + turn.submit v3<br/>(clientSubmissionId 精确对账)"]
    R3["onAuthorityReset / authorityEpoch 恢复"]
  end

  subgraph L2["线 2 · 对话内容架构 (conversation-content · 已落地)"]
    C1["transcript-budget.ts + readBlock + DeferredProjectionStore"]
    C2["content/: ContentPolicy / OmpResourceChip / ImageView / Shiki Worker"]
    C3["useBlockRead + ExpandedBlocksCache (16 MiB 全局 LRU) + TranscriptDocument"]
    C4["rendererResources.ts 统一观测 + streaming-perf-gate"]
  end

  subgraph L3["线 3 · 左侧对话目录架构 (sidebar-directory v1.2)"]
    S1["Host · SessionCatalogIndex + 可重建 node:sqlite Worker<br/>history.directoryIndex / history.directoryDetails + snapshotId"]
    S2["emitResidents 去噪 + 每连接 Opt-in history.changed"]
    S3["pointerdown 预取 + offline-cached 联网后再读正文"]
  end

  subgraph L4["线 4 · 工具链与投影解析架构 (本设计 v1.2.5)"]
    T1["contracts/transcript-projection.ts<br/>唯一共享投影核 + 单一 MCP 净化 + 值类型白名单"]
    T2["两类流式治理 + 逐条预算媒体/Changes摘要 + 无状态回读资格<br/>+ 后台占位保活 & WorkTape 显式域清除"]
    T3["conversation/tools/: 稳定 ToolView + NormalizedToolEnvelope<br/>+ 11 域适配与纯 Changes 提取 + 固定槽位展开"]
  end

  T1 -->|"同构净化投影喂给 Live / Transcript / Archive"| C1
  T1 -->|"可选复用纯角色与悬空 async 规则"| S1
  T1 -->|"本机冷归档与在线预取同构零跳变"| S3
  T2 -->|"readBlock 严格走 bulk 车道，禁止挂载自动拉取"| R1
  T2 -->|"tool.updated / argsPreview 绝不触发 residents.changed"| S2
  T3 -->|"OutputMeta 内部资源统一走 OmpResourceChip"| C2
  T3 -->|"原地结构化展开共享 TruncatedBlockBar 订阅控制器"| C3
  R3 -->|"Host 重启自动重定位持久化已展开卡片"| T3
  R2 -->|"改造 conversationStore 严守 clientSubmissionId 主干"| T2
  T3 -->|"解析缓存有界并入观测 + 展开锚定入 perf 门禁"| C4
```

### 3.1 与对话内容线（`feat/conversation-content`）的 6 个有机咬合点

1. **统一内部协议芯片（`OmpResourceChip` 取代旧 `SpillLink`）与 MCP 受限内容策略**：
   - `ToolOutputMetaFooter` 展示由受信投影签出的 `artifact://<id>` / `local://<id>.log` 完整输出或样本链接时，**直接挂载 [`OmpResourceChip`](../../../apps/renderer/src/content/inline/OmpResourceChip.tsx)（`readOnly`）**，继承 [`InternalResourceRouter`](../../../apps/renderer/src/content/resourceRoutes.ts) 的 13 种协议能力矩阵与子代理隐私隔离守卫；
   - **MCP 文本、第三方 URI 与正文图片全路径隔离**：上游 [`mcp/tool-bridge.ts:309-327`](https://github.com/can1357/oh-my-pi/blob/a5f826f1852f60006122faf97da8a784dee50396/packages/coding-agent/src/mcp/tool-bridge.ts) 会将第三方资源 URI 写回普通文本（如 `[Resource: artifact://7 (text/plain)]`），且即便在受限策略下，[`hastRenderer.tsx:119`](../../../apps/renderer/src/content/hastRenderer.tsx) 与 [`ImageView.tsx:44`](../../../apps/renderer/src/content/inline/ImageView.tsx) 仍可能对部分正文图片输出带 `src` 的 `<img>` 元素。因此规定：① 首版 MCP 文本可采用纯文本渲染；② 若保留富文本，须使用受限 `preset="mcp-content"`（`files: false, terminal: false, resources: "none"`）并强制将正文内图片仅渲染为惰性占位或显式用户触发动作（0 自动图片加载），实际内联图片仅来自单一受预算媒体槽；③ 仅受信第一方投影签出的资源字段可进入 `InternalResourceRouter`，MCP `resource_link` / `resource.uri` 仅允许安全展示原始 URI、MIME、大小与「复制 URI」。
2. **贯通 `ContentPolicy` 场景策略与图片安全边界**：
   - `adapters/forge.tsx`（GitHub / GitLab）显式传入 `preset="forge-content"`；`adapters/mcp.tsx`（含 MCP 兜底/全文入口）显式传入受限 `preset="mcp-content"`（`files: false, resources: "none"`）；其余受控本地工具 Markdown 使用 `preset="tool-output"`；
   - `adapters/mcp.tsx` 呈现外部 `http(s)` / `//` 图片链接时统一走 [`ImageView`](../../../apps/renderer/src/content/inline/ImageView.tsx) 的 `ExternalImageCard`（用户点击前零网络请求）。
3. **工具卡结构化展开与 `TruncatedBlockBar` 共享底层订阅控制器**：
   - 从 [`TruncatedBlockBar.tsx:23`](../../../apps/renderer/src/content/blocks/TruncatedBlockBar.tsx) 抽离共享状态机与缓存订阅控制器（对接 [`useBlockRead.ts`](../../../apps/renderer/src/content/useBlockRead.ts) 与 [`expandedBlocksCache.ts`](../../../apps/renderer/src/content/expandedBlocksCache.ts)），供正文省略条与 `useHydratedTool` 共用同一套 16 MiB 全局 LRU、256 KiB 自动切换 `TranscriptDocument`、`onAuthorityReset` 持久化重定位与版本键控逻辑；
   - **内存计费纪律**：`useHydratedTool` 在 `useMemo` 内按需解析缓存文本，**绝不在全局另存脱离 `expandedBlocksCache` 计费的已解析大 JSON 缓存**。
4. **守住 `ContentOmission` 编译期安全不变量并解耦净化标注**：
   - `omissions` 仅保留 `{ state: "deferred", ref }`、`{ state: "unavailable", reason, ref?: never }` 与 `{ state: "redacted", ref?: never }` 三态；
   - 局部净化信息独立记录在块级 `sanitizations`（见第 5.3 节），既守住 `ref?: never` 安全不变量，又不会在小对象未延迟时误触发 `truncated: true`。
5. **遵守 Shiki 高亮预算与虚拟列表锚定门禁**：
   - 代码行、Diff、`grep.displayContent` 高亮树复用 [`toolCodeHighlight.tsx`](../../../apps/renderer/src/highlight/toolCodeHighlight.tsx)（Shiki ES Worker + `HIGHLIGHT_MAX_UNITS = 98,304` 护栏，流式态传 `{ disabled: live }`）；
   - 扩展 [`scripts/streaming-perf-gate.mjs`](../../../scripts/streaming-perf-gate.mjs) 与 [`streamingFrameCost.test.tsx`](../../../apps/renderer/src/conversation/streamingFrameCost.test.tsx)，验证工具卡展开锚定漂移 `<= 2 px` 与帧成本零回退。
6. **统一接入 [`rendererResources.ts`](../../../apps/renderer/src/rendererResources.ts) 诊断观测**：
   - 有界解析缓存（`inlineDiff`、`grep.displayContent`、`ast_edit` 渲染树）统一注册到 `registerRendererResource("content", ...)` 上报条目与估算字节数。

### 3.2 与桌面响应线（`feat/studio-responsiveness`）的 3 个咬合点及诚实恢复边界

1. **严守 [`traffic.ts`](../../../apps/desktop/src/remote/traffic.ts) 三车道流控**：`session.transcript.readBlock` 归属 `bulk` 车道（`BULK_SLOTS = 4`），`useHydratedTool` **严禁挂载或滚入视口时自动预拉取**，100% 由用户点击触发。
2. **保护 `conversationStore.ts` 双线正交主干**：补接实时 `workTape`（整组替换语义）与 `startedAt` 时，严禁改动 `clientSubmissionId` 精确对账（`settlePending`）与单消息 `contentCursor` 原地合并逻辑。
3. **四类场景诚实恢复与离线能力边界（不作超架构承诺）**：

| 场景 | 真实机制 | 明确可恢复 / 可展示内容 | 明确不可承诺（诚实降级） |
| --- | --- | --- | --- |
| **① 切后台标签 / 同 Host 重连（含跨轮后台任务隔离）** | `ConversationEventFanout` 进程内回放缓冲 + 前台轮次与后台作业生命周期分离 + `ReplayTextBuffer` 256 KiB 尾窗 + `ConversationCoalescer` 保元数据 | 最新尾窗输出、头部省略标识、`workTape`（含显式清除状态）/`images`/`askPreview`；**由明确的前台轮次生命周期推进当前轮次，旧轮后台任务按 §5.1 的所属消息、调用和作业身份独立保留有界状态，迟到进度/终态绝不清空新轮前台正文或倒退当前轮次**；若确有前缀不可恢复，Host 显式报告回放不完整（绝不误报 `complete`）并触发重取权威基线页 | 超出 256 KiB 尾窗的历史流式中间行（终态按字段资格与 artifact 规则查看） |
| **② 独立 Host / Runtime 崩溃重建** | 新 Host 进程启动、`authorityEpoch` 递增、前端 `onAuthorityReset` 触发持久化 `relocate` | **已落盘 JSONL** 中的历史消息、已结算工具结果、已落盘大块的 `readBlock` 续读 | **死掉 Host 进程内存中的未落盘实时流式日志与临时 `workTape` 无法从新 Host 恢复**；活跃回合按权威重置/断线态诚实收敛 |
| **③ 本机冷归档打开** | Host `session-archive-reader.ts` 直接读本机 JSONL + 共享 `transcript-projection.ts` | 与在线持久投影完全同构的工具正文、图片、`computerFrame`、`richText`/`atomReferences`、悬空 `async.running → unknown` | 无额外运行时内存状态 |
| **④ 远程 SSH / WSL 离线缓存（`offline-cached`）** | 对齐侧栏 `v1.2`：`TargetDirectoryController` 仅保留已加载的目录元数据与缓存行 | 离线可见项目与对话标题列表；点击缓存行时触发 `connect(target.targetId)` → 就绪校验（`navigationGate`）→ 拉取远端对话正文 | **不承诺离线状态下直接阅读未拉取的远程对话正文**（如需真离线正文阅读，须另立本地远端正文加密缓存方案） |

### 3.3 与左侧对话目录线（`sidebar-directory-architecture` v1.2）的协同与共享文件归属

1. **对齐侧栏 `v1.2` 真实协议与状态面**：
   - 侧栏 `v1.2` 使用 `history.directoryIndex` + `history.directoryDetails`（有界不可变 `snapshotId` + `workspaceRevision`/`detailsRevision`）、每逻辑连接 Opt-in `history.changed`、`(authorityId, authorityEpoch, connectionGeneration)` 身份栅栏与可选重建 `node:sqlite` Worker；
   - 本设计不改动任何 `history.*` 目录协议，并严守 **`conversation.tool.updated`（含 `workTape`）与 Phase D `argsPreview` 绝不触发 `residents.changed` 广播**，保障侧栏在工具流式期间维持 0 次无关重渲染。
2. **纯函数共享（单向、零循环依赖）**：
   - 侧栏 `v1.2` 的 `packages/studio-host/src/session-catalog-index.ts` 可直接复用本设计在 `packages/studio-protocol/src/contracts/transcript-projection.ts` 导出的零依赖纯函数（`publicConversationRole`、`isHarnessInjectedUserMessage`、`normalizePendingAsyncJob`），消除左右视图对消息可见性与悬空后台任务的判定差异（若侧栏先合入，可在后续小提交接入复用，互不阻塞）。
3. **跨线共享文件合流归属表**：

| 共享文件 | 侧栏 `v1.2` 改动范围 | 工具链 `v1.2.5` 改动范围 | 合流规则 |
| --- | --- | --- | --- |
| `apps/renderer/src/i18n/locales/{zh,en}.ts` | `sidebar.*` / 离线缓存与重连词条 | `tool.*` / `outputMeta.*` / 截断与脱敏词条 | 按顶层命名空间前缀隔离，追加式合并，合并后必跑 `i18n.test.ts` |
| `doc/feature-index.md` | 左侧目录与索引章节 | 对话与工具链、投影解析章节 | 分章节编辑，后合入者补齐索引 |
| `scripts/core-suites.mjs` | 侧栏索引与目录核心套件 | `transcript-projection` / 工具适配核心套件 | 追加式合并，后合入者跑全量 `npm run check` |
| `omp-patch/overlay/` | **零改动（留 `studio.25`）** | **Phase B 独占合龙 `studio.25 → studio.26`**（Phase D 如启用另占 `studio.27`） | 串行推进，严禁两线同时触碰 `omp-patch/` |

---

## 4. 支柱一 · 共享权威投影核、单一 MCP 净化投影与值类型守卫白名单

### 4.1 共享投影核设计（`packages/studio-protocol/src/contracts/transcript-projection.ts`）

沿用已验证的 `transcript-budget.ts` 与 `work-tape.ts` 镜像范式，新增纯函数契约模块 **`packages/studio-protocol/src/contracts/transcript-projection.ts`**，经 `npm run protocol:sync` 自动镜像至 `omp-patch/overlay/packages/coding-agent/src/studio/generated/contracts/transcript-projection.ts`。

**硬约束**：零 `throw`、零 `node:*` 导入、零 React 依赖、零 `validate*Result`/`validate*Event`。

核心收口 7 组权威纯函数：

| 导出函数 | 职责与入参设计 | 消灭的漂移与受益消费者 |
| --- | --- | --- |
| `shortenHomePath(text, homeDir?)` | 显式传入 `homeDir`（不再内部调 `os.homedir()`），统一 POSIX / Win32 分隔符归一化为 `~/` | 消除 `conversation-sanitizer.ts` 与 `session-archive-reader.ts` 两份实现 |
| `isComputerContinueMessage(value)`<br/>`publicConversationRole(role, message?)`<br/>`isExecutionMessageRole(role)`<br/>`isHarnessInjectedUserMessage(message)` | 统一角色可见性规则与 `bashExecution`/`pythonExecution` 归类；与用户多块投影配合消除三路分裂 | 修复可见性分裂；同时开放给侧栏 `SessionCatalogIndex` 复用 |
| `projectUserMessageBlocks(content, options)`<br/>`unavailableBinaryImageBlock()` | **统一用户消息多块投影顺序**：严格按输入块顺序逐块保留 `text` 与 `image` 占位（`text("one") → image → text("two")` 在三路均产出完全一致的 3 块下标，不再由 Live 合并为 `"onetwo"`） | **修复 Live vs Transcript/Archive 用户消息 `blockIndex` 错位，保障 `relocate` 精确定位** |
| `isReplyWriteCall(toolName, args)`<br/>`projectAdvisorContent(details, content, homeDir?)` | 统一 `out://` 正式答复判定与 Advisor 卡片投影 | 消除 `archive-reader` 手抄 `projectAdvisorContent` |
| `normalizePendingAsyncJob(block, hasFinalResult, isLiveRunningJob)` | 按 §5.1 先匹配所属调用，再传入该作业的结算与活跃标志。仅当 `!hasFinalResult && !isLiveRunningJob && block.data?.async?.state === "running"` 时降级为 `"unknown"`。在线主/子会话查询全部候选，离线归档传 `isLiveRunningJob = false` | 避免误用其他消息的同名作业，保留真实活跃状态 |
| `probeRasterDimensions(bytes)`<br/>`projectToolMediaCore(content, rawDetails, options)` | 统一实现 192 KiB 预算、最多 8 张内联图、最多 50 条 `computerFrame` 引用、MIME/Base64 校验、`workTapeResultDetails` 剥离；内置零依赖 PNG/JPEG/GIF/WebP 头部尺寸读取（支持注入上游 `parseImageMetadata`） | **打通本机冷归档的工具图片与 `computerFrame` 平权**，带回 `width`/`height` 防 CLS 跳动 |
| `publicRichText(rich, homeDir?)`<br/>`scanWireReferenceTokens(text)`<br/>`projectArchiveBodyAtoms(text, sessionId, authored, entryResolver)` | 无 Runtime 依赖的 `RichText` 公开净化（剥离媒体字节与秘密 extras，保留 16 KiB 预算）与 `$$IMGn$$`/`$$VIDn$$`/`$$ATTn$$`/`$$MDLn$$` 扫描器（严守 `$$SECn$$` 跳过） | **恢复本机冷归档的用户胶囊与 `atomReferences`** |

### 4.2 单一权威 MCP 公开投影（闭合文本多形态、嵌套调用与旧端路径）

核验上游 [`mcp/tool-bridge.ts:374-443`](https://github.com/can1357/oh-my-pi/blob/a5f826f1852f60006122faf97da8a784dee50396/packages/coding-agent/src/mcp/tool-bridge.ts)、[`tools/output-meta.ts:430`](https://github.com/can1357/oh-my-pi/blob/a5f826f1852f60006122faf97da8a784dee50396/packages/coding-agent/src/tools/output-meta.ts) 与 [`tools/tool-commands.ts:474`](https://github.com/can1357/oh-my-pi/blob/a5f826f1852f60006122faf97da8a784dee50396/packages/coding-agent/src/tools/tool-commands.ts) 确认，MCP 公开净化必须同时覆盖 **4 条真实路径**，缺一不可：
1. **格式化正文 `content[]` 与结构化派生**：不仅包含单块 `JSON.stringify(structuredContent)`，还包括 MCP SDK `{ result: [...] }` 包装值被拆成多段文本、`Error:` 错误前缀以及末尾追加 `OutputMeta` 通知的混合文本；
2. **原始块数组 `details.rawContent`**：同时存在 `rawContent[].text`（可能与 `structuredContent` 或 `{ result: [...] }` 逐项同源，单靠整串比对无法匹配）以及图像 `data`、音频 `data`、嵌入 `resource.blob` 二进制载荷；
3. **原生嵌套包装路径**：Bash dispatch 将内嵌工具详情挂在 `details.toolCommands[].inner`（及 `xdev.inner`），不能仅靠外层 `toolName` 判断是否为 MCP 载荷；
4. **旧 Runtime / 旧存档记录**：旧端并未运行新版净化，且缺少 `sanitizations` 绝不等于已净化，通用兜底与全文入口必须遵循同一保守降级约定。

**v1.2.5 单一权威公开投影规则（`sanitizeMcpPublicProjection()`，在进入 `fitTranscriptFrame()` 前由 Runtime 与 Host Archive 共享执行）**：
1. **结构特征递归识别与压帧前确定来源（含 LSP 反例保护）**：
   - 对顶层 `toolResult.details` 及递归遍历的原生包装路径（`details.toolCommands[].inner`、`xdev.inner`），以 MCP 结构特征（`mcpToolName` / `rawContent` / `structuredContent` 或 MCP 工具名）识别，**严禁仅凭单独的 `serverName` 误判 MCP**（[`tools/details/lsp.ts:29`](https://github.com/can1357/oh-my-pi/blob/a5f826f1852f60006122faf97da8a784dee50396/packages/coding-agent/src/tools/details/lsp.ts) 的 LSP 详情也含 `serverName`，须与 [`tools/details/mcp.ts:71`](https://github.com/can1357/oh-my-pi/blob/a5f826f1852f60006122faf97da8a784dee50396/packages/coding-agent/src/tools/details/mcp.ts) 区分）；
   - **压帧前固化来源与公开范围**：因 `fitTranscriptFrame()` 压帧可把嵌套 MCP Bash 与普通 Bash 的 `data` 均裁成 `{}`，Phase B 必须在压帧前独立记录来源与公开投影结论（独立于可能被裁掉的 `data`），贯穿首帧正文、引用与附件操作；Phase A 面对旧端包装工具时，严格区分「确定为普通结果」与「详情被裁/不完整、无法判定」，后者保持安全摘要、禁止新增正文回退/复制/全文读取且**绝不自动拉取详情来判别**。
2. **结构化值先净化，全部已知派生文本副本同源重生**：
   - 先使用值类型守卫规则净化 `details.structuredContent`，生成唯一的 `publicStructuredContent`（同时保留结构化派生映射关系）；
   - 对 `rawContent[].text` 与格式化 `content[]` 的文本段（按已知结构剥离 `Error: ` 前缀与末尾 `OutputMeta` 通知区后），复用与上游 `structuredContentAlreadyInText()` 同源的结构匹配规则——覆盖**整体 `structuredContent`、单键包装 `{ result: value }`、以及 `{ result: [...] }` 按项拆分的每一段文本**——凡确认由 `structuredContent` 派生的文本段（包括 `output` 与 `rawContent[].text`），**一律使用已净化的 `publicStructuredContent` 对应项重新生成公开文本**，彻底消除 `data` 已 `[redacted]` 而 `output`/`rawContent[].text` 仍保留原值的跨副本泄露；
   - 对无法证明来源于 `structuredContent` 的旧记录/自由文本，保持诚实边界（绝不启发式扫描改写无关自由文本；在旧 Runtime 未确认净化时对 MCP 展示/复制/展开执行保守降级，见 §10.1–§10.2）。
3. **`rawContent` 与嵌套内层二进制彻底剥离（单一媒体槽不变量）**：
   - **图像块（`type: "image"`）**：全部收口至受预算的单一 `media[]` 槽位（192 KiB / 8 张）；**允许内联图在受预算媒体槽中存在一份，严禁在 `rawContent`、`toolCommands[].inner.rawContent`、`output`、`readBlock` JSON、复制或缓存等其余通道重复出现**；`rawContent[i]` 原地移除 `data` base64，仅保留 `{ type: "image", mimeType, mediaIndex | omittedReason }` 引用；
   - **音频块（`type: "audio"`）与嵌入二进制资源（`resource.blob`）**：无论顶层还是 `toolCommands[].inner`，一律原地移除 `data`/`blob` base64，仅保留 `{ mimeType, byteLength, uri?, name?, stripped: true }` 元数据，永不进入序列化文本或 `readBlock` 载荷。
4. **上游预裁剪、附件与跨数据源投影保证（第三轮 P0 补全）**：
   - **上游预裁剪与附件入口**：上游 [`sdk.ts:4431`](https://github.com/can1357/oh-my-pi/blob/a5f826f1852f60006122faf97da8a784dee50396/packages/coding-agent/src/sdk.ts) 与 [`output-meta.ts:523,660`](https://github.com/can1357/oh-my-pi/blob/a5f826f1852f60006122faf97da8a784dee50396/packages/coding-agent/src/tools/output-meta.ts) 在 Studio 投影前就可能把大 MCP 结果存为附件、裁成 `direction=middle` 首尾预览并移除 `rawContent`（独立读取路径 [`resource-service.ts:163`](../../../omp-patch/overlay/packages/coding-agent/src/studio/services/resource-service.ts)）。规定：能确定派生关系时，从净化后的 `publicStructuredContent` 重建公开文本及公开附件；对已被上游裁剪且来源无法确定的副本，只展示安全摘要；**原附件必须具备明确的公开投影保证才允许进入「打开完整日志」，若首版无法可靠产出公开净化附件则先关闭 MCP 原附件直开入口**。
   - **逐片按当次数据源校验投影保证（拦截同版本非零偏移换源）**：[`BlockReader`](../../../apps/renderer/src/content/blockReader.ts)（`L41`）与 [`facade/history.ts:332`](../../../packages/host-client-api/src/facade/history.ts) 换源时，归档与运行时对相同内容可产出一致的 `version`（[`transcript-budget.ts:27,85`](../../../packages/studio-protocol/src/contracts/transcript-budget.ts)），因此换源可能从非零偏移续读而不触发 `restartedFromZero`，单看末次来源无法证明前序分片受保护！规定：**每次分片进入拼接、缓存或展示前，均按当次数据源能力/投影版本独立确认投影保证**（沿用现有能力协商与分层，不引入结果校验器）；无法确认则立即停止展示并撤销该读取对应的旧内容与复制入口；若投影保证发生变化，清除旧分片并从受支持来源重新开始；沿用 `[access.key, location, version]` 键，并对 [`TruncatedBlockBar.tsx:49`](../../../apps/renderer/src/content/blocks/TruncatedBlockBar.tsx) 缓存命中与 [`TranscriptDocument.tsx:34`](../../../apps/renderer/src/content/blocks/TranscriptDocument.tsx) 已打开分页窗同步执行失效（普通非 MCP 字段同版续读保持可用）。
5. **单一真源贯穿全链路与交付原子性**：首帧、`DeferredProjectionStore`、Host Archive、`readBlock`、`relocate`、复制、通用兜底与 `ExpandedBlocksCache` **100% 消费该单一公开投影**；Phase A 不提前开放未净化 MCP 历史正文展示，与 Phase B 安全投影原子合流。

### 4.3 值类型守卫的脱敏白名单与可靠单点镜像（确保辅助函数被同步脚本保留）

1. 核验 [`scripts/sync-studio-protocol.mjs:25-54,119-124`](../../../scripts/sync-studio-protocol.mjs) 确认：同步脚本对 `conversation.ts` 仅保留显式白名单顶层声明，私有辅助函数 `isNumericUsageValue` **不会被 `conversation.ts` 的现有保留条件自动镜像**。
2. **可靠单点落位方案**：将 `CONVERSATION_REDACT_KEY_PATTERN`、`CONVERSATION_USAGE_TOKEN_KEYS`、`isNumericUsageValue` 与 `conversationRedactKey(key, value?)` **直接定义在完整镜像的纯函数模块 `packages/studio-protocol/src/contracts/transcript-projection.ts` 中**（在 `sync-studio-protocol.mjs` 中与 `transcript-budget.ts` 同级整文件保留全部 `FunctionDeclaration` 与 `VariableStatement`），再由 `conversation.ts` 与 Overlay `conversation-protocol.ts` 共同重导出——彻底消除“漏同步私有 helper 导致构建断裂”的隐患！
   ```ts
   // packages/studio-protocol/src/contracts/transcript-projection.ts（整文件镜像）
   export const CONVERSATION_REDACT_KEY_PATTERN =
     /token|secret|password|api[_-]?key|authorization|cookie|providerpayload/iu;

   /** Non-credential numeric token count, budget, and sampling-limit keys. */
   export const CONVERSATION_USAGE_TOKEN_KEYS =
     /^(tokens|tokensBefore|tokensUsed|tokenBudget|remainingTokens|contextTokens|inputTokens|outputTokens|totalTokens|tokenUsage|tokensPerSecond|cacheReadTokens|cacheWriteTokens|reasoningTokens|maxTokens|max_tokens|maxOutputTokens|maxInputTokens|maxCompletionTokens|promptTokens|completionTokens)$/iu;

   function isNumericUsageValue(value: unknown, depth = 0): boolean {
     if (typeof value === "number") return Number.isFinite(value) && value >= 0;
     if (depth >= 2 || value === null || typeof value !== "object" || Array.isArray(value)) {
       return false;
     }
     const entries = Object.entries(value as Record<string, unknown>);
     return entries.length > 0 && entries.every(([, v]) => isNumericUsageValue(v, depth + 1));
   }

   export function conversationRedactKey(key: string, value?: unknown): boolean {
     if (CONVERSATION_USAGE_TOKEN_KEYS.test(key)) {
       if (value === undefined || isNumericUsageValue(value)) return false;
       return true;
     }
     return CONVERSATION_REDACT_KEY_PATTERN.test(key);
   }
   ```
   - **安全红线**：`accessToken`、`refreshToken`、`idToken`、`authToken`、`csrfToken`、`bearerToken`、`sessionToken`、`apiToken` 等未列入白名单的键继续 100% 拦截；**即便工具把字符串凭证塞在 `tokenBudget: "sk-live-..."` 或 `max_tokens: "Bearer ..."` 里，因为值不是有限非负数字，仍会被 100% 脱敏为 `"[redacted]"`**。
   - 全部 JSON 净化调用点（Runtime `conversation-sanitizer.ts` 与 Host `session-archive-reader.ts`）必须向 `conversationRedactKey(key, entryValue)` 传入当前键值；删除 Overlay [`conversation-protocol.ts:78-89`](../../../omp-patch/overlay/packages/coding-agent/src/studio/conversation-protocol.ts) 手工副本，改为从 `./generated/contracts/transcript-projection` 重导出。

---

## 5. 支柱二 · 两类流式传输治理、无损 `WorkTape`、媒体预算保护与可恢复截断闭环

### 5.1 调用归属、后台作业生命周期与回放预算

依据 [`conversation-live-projector.ts:976,1008`](../../../omp-patch/overlay/packages/coding-agent/src/studio/services/conversation-live-projector.ts)、[`work-tape.ts:114`](../../../packages/studio-protocol/src/contracts/work-tape.ts)、[`conversation-media.ts:82`](../../../omp-patch/overlay/packages/coding-agent/src/studio/services/conversation-media.ts) 与 [`conversation.ts:521`](../../../packages/studio-protocol/src/contracts/conversation.ts)，以下规则适用于实时事件、历史重建与回放。

#### 5.1.1 调用身份与历史重建

同一会话内，前台调用以 **所属助手消息 `itemId`（实时为 `messageId`）和 `toolCallId`** 定位。后台作业再绑定 `jobId`。会话范围沿用目标、主会话与子会话隔离规则。进程代次用于隔离实时缓存，磁盘重建必须能在代次变化后找到原调用。

[上游工具结算记录](https://github.com/can1357/oh-my-pi/blob/a5f826f1852f60006122faf97da8a784dee50396/packages/coding-agent/src/session/transcript/tool-execution.ts) 目前只有调用 ID、名称和结果。[根会话重建](https://github.com/can1357/oh-my-pi/blob/a5f826f1852f60006122faf97da8a784dee50396/packages/coding-agent/src/sdk.ts) 会创建新的作业管理器，[作业 ID 分配](https://github.com/can1357/oh-my-pi/blob/a5f826f1852f60006122faf97da8a784dee50396/packages/coding-agent/src/async/job-manager.ts) 可以再次产生 `build-demo`。第六轮磁盘实测中，A、B 都已写入正确的 `job_result`，但 [Runtime](../../../omp-patch/overlay/packages/coding-agent/src/studio/services/session-transcript-service.ts) 与 [Host Archive](../../../packages/studio-host/src/session-archive-reader.ts) 均按相同的两个 ID 取最后一份结果，两张卡都显示 B。

1. **登记与写入**。第五轮 `AgentSession + SessionManager` 的 5 组顺序对照有 3 组失败。Phase B 需让[活动帧与后台登记](https://github.com/can1357/oh-my-pi/blob/a5f826f1852f60006122faf97da8a784dee50396/packages/coding-agent/src/session/agent-session.ts) 按所属调用区分并按作业消费早到终态，确保一次结算只记录一次。[写入 `job_result`](https://github.com/can1357/oh-my-pi/blob/a5f826f1852f60006122faf97da8a784dee50396/packages/coding-agent/src/session/agent-session.ts) 时保存所属助手消息 ID。若执行早于消息落盘，复用[预留消息 ID](../../../omp-patch/overlay/packages/coding-agent/src/studio/services/conversation-entry-identity.ts#L47)，或在调用及结算记录两侧持久化同一稳定调用标识。该标识必须在事件乱序时仍可关联。切换会话后，旧作业不得写入新会话，保留[既有回归](https://github.com/can1357/oh-my-pi/blob/a5f826f1852f60006122faf97da8a784dee50396/packages/coding-agent/test/agent-session-job-results.test.ts)。
2. **历史关联**。Runtime 与 Archive 先按原始 ID 关联调用、占位和结算记录，关联后统一生成公开 ID。原始 ID 超过 [256 字符](../../../packages/studio-protocol/src/contracts/conversation.ts) 时，[Runtime 缩写](../../../omp-patch/overlay/packages/coding-agent/src/studio/services/conversation-sanitizer.ts) 和 [Host 缩写](../../../packages/studio-protocol/src/conversation-text.ts) 必须一致。禁止用原始 ID 建表再用缩写 ID 查询。旧 JSONL 缺少所属标识时，只在原始调用与作业能唯一归属时合并。出现歧义则保留各自已知结果，未确认的作业标为 `unknown`，不得按最近一条、名称或顺序猜测。仅展示当前分支上的调用，明确归属于该调用的迟到结算即使写在其他分支也可合入。
3. **实时传递与在线重读**。Runtime、[协议](../../../packages/studio-protocol/src/contracts/conversation.ts) 与 [Overlay](../../../omp-patch/overlay/packages/coding-agent/src/studio/conversation-protocol.ts) 的 `tool.started / updated / completed` 全程携带调用归属。Host 合流、回放与 [Store](../../../apps/renderer/src/conversation/conversationStore.ts) 使用同一身份。[主会话](../../../omp-patch/overlay/packages/coding-agent/src/studio/host/runtime-services.ts)、[子会话](../../../omp-patch/overlay/packages/coding-agent/src/studio/host/runtime-services.ts)、[投影器集合](../../../omp-patch/overlay/packages/coding-agent/src/studio/services/conversation-projector-hub.ts) 与[历史解析器](../../../omp-patch/overlay/packages/coding-agent/src/studio/services/session-transcript-service.ts) 均能按所属调用查询同 ID 的多份活作业。旧事件无法唯一归属时保留各自已有结果并触发权威重读。
4. **回放与展示**。Phase B 将所属消息 ID 传入 [`shell.view.read/release`](../../../packages/studio-protocol/src/contracts/runtime-views.ts)、[ShellView](../../../apps/renderer/src/conversation/ShellView.tsx) 和 [Overlay](../../../omp-patch/overlay/packages/coding-agent/src/studio/runtime-views-protocol.ts)。[回放缓存](../../../omp-patch/overlay/packages/coding-agent/src/studio/services/runtime-view-service.ts)、[实时轨迹与作业流](../../../omp-patch/overlay/packages/coding-agent/src/studio/services/runtime-view-service.ts)、[输入等待](../../../omp-patch/overlay/packages/coding-agent/src/studio/services/runtime-view-service.ts) 及[历史轨迹](../../../omp-patch/overlay/packages/coding-agent/src/studio/services/runtime-view-service.ts) 均按所属调用选择。旧端无法唯一定位时提示回放不可用。Phase C 的测试面板、定位和折叠沿用该身份，见 §7.2。

#### 5.1.2 占位、进度与终态

- **占位与正文分离**。在 [Runtime](../../../omp-patch/overlay/packages/coding-agent/src/studio/services/conversation-live-projector.ts) 先发纯元数据、再发第一段 `append` 时，[Store](../../../apps/renderer/src/conversation/conversationStore.ts) 曾将 `started` 与 `progress` 拼成 `startedprogress`。占位仅供显示，不能充当追加前缀。区分「未收到正文」与「已收到空正文」。无文本的 WorkTape、进度或清除事件不得建立或改写输出基线。
- **同一作业的终态不可倒退**。上游可能[先完成作业再返回占位](https://github.com/can1357/oh-my-pi/blob/a5f826f1852f60006122faf97da8a784dee50396/packages/coding-agent/src/session/agent-session.ts)。[Runtime](../../../omp-patch/overlay/packages/coding-agent/src/studio/services/conversation-live-projector.ts) 应保留早到终态。确认 `completed`、`failed` 或 `cancelled` 后，Runtime、Host 与 Store 都不得让迟到的 `running` 占位或旧进度覆盖状态与正文。另一作业复用同一调用 ID 时仍应能启动。
- **终态撤销旧占位**。基线中，820,004 B 的大占位被短正文 `NEW` 替代后，[新结果未生成延迟引用](../../../omp-patch/overlay/packages/coding-agent/src/studio/services/conversation-live-projector.ts)，[旧槽仍能返回占位](../../../omp-patch/overlay/packages/coding-agent/src/studio/services/deferred-projection-store.ts)。同一作业进入权威终态时，必须同步替换或撤销旧槽，即使新终态可内联、显式为空或整字段不可读。仅状态终态按下述规则保底，同时保留[新内容落盘前可读](../../../omp-patch/overlay/packages/coding-agent/test/studio-conversation-live-projector.test.ts)的保证。
- **停止运行与折入历史**。只有业务终态（`!isPendingBackgroundResult(result)`）才停止运行态显示。后台占位 `completed` 继续接收进度。前台工具先完成时，[Store](../../../apps/renderer/src/conversation/conversationStore.ts) 保留终态记录，直到[结果折入所属消息](../../../apps/renderer/src/conversation/conversationStore.ts)。
- **仅状态完成与空串**。[Live](../../../omp-patch/overlay/packages/coding-agent/src/studio/services/conversation-live-projector.ts)、[Transcript](../../../omp-patch/overlay/packages/coding-agent/src/studio/services/session-transcript-service.ts) 和 [Archive](../../../packages/studio-host/src/session-archive-reader.ts) 按是否存在文本块区分 `output === undefined` 与 `output === ""`。前者由 [Host](../../../packages/studio-host/src/conversation-events.ts) 在丢弃进度前保留同一作业最后的有界公开输出及截断标记，后者显式清空旧输出。崩溃恢复遵循 §3.2。

#### 5.1.3 延迟字段何时可以释放

**撤销旧占位和确认新结果是两个独立操作。** 当前 [`settleProjection`](../../../omp-patch/overlay/packages/coding-agent/src/studio/host/runtime-services.ts) 分别检查消息存在和调用 ID 存在。若 A 已有结果、B 仅有调用，两项检查可能分别由 B、A 满足。第六轮在内存中控制确认时机，B 的 820,000 B 正文在确认前可读，过早确认后报 `Public content is unavailable`，B 真正写入后恢复可读。

1. [保留延迟字段](../../../omp-patch/overlay/packages/coding-agent/src/studio/services/deferred-projection-store.ts) 时记录当前槽位实例、会话范围、所属消息、调用与作业身份、字段位置及公开版本。发起[异步确认](../../../omp-patch/overlay/packages/coding-agent/src/studio/services/conversation-live-projector.ts) 时捕获待确认的槽位实例，不能让早先发出的回调确认稍后新建或替换的槽位。
2. [确认持久化](../../../omp-patch/overlay/packages/coding-agent/src/studio/services/deferred-projection-store.ts) 必须确认**同一所属调用的该字段**可从持久记录重建，且公开版本与当前槽一致。工具参数核对所属调用记录，结果核对该调用的 `toolResult` 或相应作业的 `job_result`。仅有调用、同 ID 的其他结果或实时缓存命中都不能证明结果已落盘。
3. 证据不足时保持 `pending`，让内存和临时文件中的新内容继续按原权限与分支规则[供回读](../../../omp-patch/overlay/packages/coding-agent/src/studio/services/deferred-projection-store.ts)，在对应写入完成后重新确认。终态替换、撤销、换分支或换代使旧回调失效。槽位已换新时，即使公开文本相同，旧回调也不能释放新内容。

#### 5.1.4 跨轮回放、WorkTape 与帧预算

1. **跨轮次后台回放隔离（修复第三轮复现的 B 轮正文消失 Bug）**：
   - 核验 [`conversation-events.ts:178,225,267`](../../../packages/studio-host/src/conversation-events.ts) 与 [`conversationEngine.ts:158`](../../../apps/renderer/src/conversation/conversationEngine.ts) 复现确认：当 A 轮后台工具仍运行、B 轮已开始输出未落盘正文 `alpha` 时，A 轮迟到的 `tool.updated`（携带旧 `turnId = A`）会触发 Host 记录轮次变化并**清空整个会话回放**，却依然返回 `complete`，导致快照恢复时 B 轮正文（`alpha` / `alpha beta`）完全消失！
   - **架构修复**：仅由明确的前台轮次生命周期推进当前 `turnId`；旧轮后台任务按 §5.1 的所属消息、调用和作业身份在独立有界槽位保存回放状态，其迟到进度与终态**绝不可清空前台新轮回放或令当前轮次倒退**；若确实发生必要前缀丢失，Host 必须显式报告回放不完整（绝不返回伪 `complete`），优先保住前台新轮数据。
2. **协议平铺字段的显式域清除语义（含纯清除更新路径）**：`conversation.tool.updated` 把 `WorkTapeDetails` 字段平铺在顶层，协议新增显式域清除信号 `workTapeCleared?: readonly ("eval" | "program" | "changes")[]`（同步声明于 `conversation.ts` 与 Overlay [`conversation-protocol.ts:130`](../../../omp-patch/overlay/packages/coding-agent/src/studio/conversation-protocol.ts)）：
   - **域缺席且不在 `workTapeCleared`**：保留前序状态；**域显式到达**：按域整组替换；**域在 `workTapeCleared`**：显式清空该域；
   - **纯清除路径必达**：仅携带 `workTapeCleared` 而无文本的更新也必须完整通过 [`conversation-live-projector.ts:936`](../../../omp-patch/overlay/packages/coding-agent/src/studio/services/conversation-live-projector.ts) 投影入口与 [`L1468`](../../../omp-patch/overlay/packages/coding-agent/src/studio/services/conversation-live-projector.ts) 待发合并（不可因“空输出”被静默丢弃）；同一域连续清除后再赋新值，以最后一次操作为准；全链路贯穿 Runtime 待发合并 → 超帧拆分 → Host Coalescer → Host Replay → Renderer Store。
3. **三层帧预算边界与超帧元数据先算预算**：
   - 明确区分三层传输上限：**Runtime 单次事件载荷 `768 KiB`**、**Host 单会话回放上限 `2 MiB`**（[`conversation.ts:397`](../../../packages/studio-protocol/src/contracts/conversation.ts)）与 **远程单帧 `16 MiB`**（[`traffic.ts:6`](../../../apps/desktop/src/remote/traffic.ts)）；
   - Runtime [`conversation-live-projector.ts:1595-1630`](../../../omp-patch/overlay/packages/coding-agent/src/studio/services/conversation-live-projector.ts) 拆分超限 `tool.updated` 时，**先计信封与全部元数据编码字节，再分剩余文本预算**（元数据本身超 `768 KiB` 则按域有界裁剪并提示）；在 Host [`conversation-events.ts:293`](../../../packages/studio-host/src/conversation-events.ts) 合并回放事件后（如 686,027 B + 196,727 B 合成 882,647 B），若要求回放单事件同样 `<= 768 KiB`，须在合并后重新计费裁剪。

**配套三处改造**：
- **Frame 压缩保护后台身份**：`toolShell()` 在裁剪超大 `toolResult.data` 时保留所属调用标识，并**强制保留最小 `{ async: { state, jobId } }`**，防止后台占位被误判为成功终态；
- **Host [`packages/studio-host/src/conversation-coalescer.ts`](../../../packages/studio-host/src/conversation-coalescer.ts)**：`Group`（`L4-L16`）与 `#materialize()`（`L209-L218`）保留 `workTape`（含 `workTapeCleared`）、`images`、`askPreview`、`replies`、`progress`，严格按「域缺席保留 / 域到达整组替换 / `workTapeCleared` 清空」合流（同时完整保留原有 UTF-8 与跨事件代理对边界保护）；
- **Renderer [`conversationStore.ts:498-540`](../../../apps/renderer/src/conversation/conversationStore.ts) & [`conversationViewModel.ts:23,193-208`](../../../apps/renderer/src/conversation/conversationViewModel.ts)**：`LiveTool`/`LiveOutput`/`ToolView` 透传 `workTape` 与 `startedAt`；业务终态停止运行态展示，结果折入所属消息后再清除实时记录。后台占位 `completed` 保持活跃。

### 5.2 两类流式生产者分治、压测时钟口径与全链路 `reply` 保护

基于 `e4d9cf27` 实测（`OutputSink.preview()` 50 ms 模拟时钟 1 MiB 产生 245 次 `replace` / 11.91× 放大），v1.2.5 显式分治两类生产者，统一压测模拟时钟，并把 `presentation: "reply"` 留头保护贯通至 Host 与 Renderer：

```mermaid
flowchart TB
  IN["partialResult 到达<br/>ConversationLiveProjector"] --> CHK0{"presentation === 'reply'<br/>(out:// 正式答复)?"}
  CHK0 -- "是" --> REPLY["Runtime / Host双回放 / Renderer<br/>三层全链路保持留头语义，绝不进64KiB尾窗"]
  CHK0 -- "否" --> CHK1{"与上次已实际发送基线<br/>构成严格单调扩展?"}
  CHK1 -- "是 · Mode 1<br/>单调追加流" --> M1["推进单调净化字节游标<br/>按 <=32 KiB 切分发 append<br/>(真 O(delta)，突破 256 KiB 不冻结)"]
  CHK1 -- "否 · Mode 2<br/>滚动窗/覆写快照<br/>(如 Bash OutputSink.preview)" --> M2["节流 >=250ms 发送 <=64 KiB replace<br/>(刷新已发送基线供后续 append 衔接)<br/>正常流节流、结束屏障保证末帧必达"]
  M1 --> REPLAY["Host ReplayTextBuffer<br/>256 KiB O(1) 尾窗滑块 + outputGap"]
  M2 --> REPLAY
  REPLAY --> UI["Renderer ToolOutputTail (64 KiB)<br/>按 replace重置/append累积/不重复计数 维护 outputGap"]
```

1. **Mode 1 · 单调追加流（真 O(delta)）**：当新文本是上次**已实际发送基线**的严格前缀扩展时，直接按单调净化字节偏移切片，以 `DELTA_MAX_BYTES = 32 KiB` 分片发 `updateMode: "append"`，突破 256 KiB 仍持续推进且流量恒为 `O(delta)`；**若一次 Mode 2 重写后又恢复追加，必须以该次已发送的替换基线衔接，绝不能误接到重写前的旧窗口**。
2. **Mode 2 · 滚动窗 / 覆写快照（高频 Bash `OutputSink.preview()` 主路径）**：当上游自行维护滚动预览窗或终端覆写导致非前缀扩展时，不猜测尾锚点 `append`，改为按 `>= 250 ms` 节流、单帧 `<= 64 KiB` 发送 `updateMode: "replace"`，且明确区分「普通节流刷新」与「结束/显式 `flush()` 强制屏障」（保证末帧必达）。
   - **压测驱动修正与第三轮确认基线**：基线与改造版均使用**同一套模拟时钟**——头部保留 20 KiB，每 50 ms 送入 4 KiB（16 行 × 256 B，编号 000–255，共 256 次 = 1 MiB），**仅在结束时显式调用 1 次 `flush()` 屏障**。第三轮实测该驱动下的真实基线为：**`replace = 245`、`append = 11`、结束刷新新增 `0`、输出纯文本 `12,484,787 B`（`11.91×`）、事件 JSON `12,566,792 B`、末次编号 `255`**。按常规覆盖最小间隔 250 ms 估算，12.75 s 内目标上限为 **至多 `52` 次常规覆盖**（结束屏障另计）；另设独立用例验证每块强制刷新时的顺序正确性。若 Phase B 压测表明 Bash 仍需进一步逼近 `O(delta)`，再评估上游 `OutputSink` 显式增量接缝。
3. **全链路保护 `presentation: "reply"`（`out://`）**：核验 [`conversationStore.ts:498-510`](../../../apps/renderer/src/conversation/conversationStore.ts) 当前对所有 `tool.updated` 无差别套用 64 KiB `ToolOutputTail`！因此必须在 **Runtime 投影器、Host 两种回放路径（`ReplayTextBuffer`/`conversation-events.ts`）以及 Renderer `conversationStore.ts:498`** 三处同步按 `presentation === "reply"` 分流，保持留头语义（必测 96 KiB `out://` 正文在前台与重放均完整保留开头）。
4. **`outputGap` 状态机语义与旧端诚实降级**：
   - 协议 `conversation.tool.updated`（`conversation.ts` 与 Overlay `conversation-protocol.ts:130` 同步补齐）新增纯可选 `outputGap?: { readonly mode: "tail" | "head-tail"; readonly elidedHeadBytes?: number; readonly elidedMiddleBytes?: number }`；
   - **三项状态规则**：① `updateMode === "replace"` 将 `outputGap` 重置为本事件值（无则清空）；② `updateMode === "append"` 仅当本地尾窗实际丢弃头部字节时累加 `elidedHeadBytes`；③ 重复回放同一序号/事件绝不重复计数；
   - Host [`ReplayTextBuffer`](../../../packages/studio-host/src/replay-text-buffer.ts) 升级为 O(1) 均摊 **256 KiB 尾窗滑块**（仅用于非 `reply` 日志），准确透传 `truncated: true` 与 `outputGap`；
   - 面对旧 Runtime（仅传 `truncated: true` 无 `outputGap`）时，仅展示中性提示「输出已截断」，**既不伪造 KiB 省略数字，也不承诺完成后必然可查看全文**。
5. **诚实五类截断/完整查看语义（对齐 `OutputMeta` + Bash `outputIncomplete`）**：
   - 补齐上游 [`output-meta-format.ts`](https://github.com/can1357/oh-my-pi/blob/a5f826f1852f60006122faf97da8a784dee50396/packages/coding-agent/src/tools/output-meta-format.ts) 与 [`details/bash.ts:39`](https://github.com/can1357/oh-my-pi/blob/a5f826f1852f60006122faf97da8a784dee50396/packages/coding-agent/src/tools/details/bash.ts) 真实字段：`artifactElidedBytes`、`headRange`、`tailRange`、`pagedSource?: true`、`columnTruncated.{artifactElidedBytes,selectorBase,lines,rawByteCap}` 与 `BashToolDetails.outputIncomplete`；
   - UI 按钮与页脚文案严格按真实数据来源区分 5 种语义：
     - **采集不完整（最高优先警告）**：`BashToolDetails.outputIncomplete === true` 或存在 `artifactError` 或无 `ref` 且 `truncated: true`；
     - **展开公开投影**：存在 `omissions[part].state === "deferred"`（`readBlock` 恢复公开投影）；
     - **打开完整日志**：`OutputMeta.truncation.artifactId`（或 `columnTruncated.artifactId`）且无 `artifactElidedBytes`；
     - **查看首尾样本**：`artifactId` 存在且 `artifactElidedBytes > 0`；
     - **来源分页**：`OutputMeta.pagedSource === true` 或存在 `truncation.nextOffset` / `columnTruncated.selectorBase`（不虚构未知总数）。

### 5.3 无状态 `readBlock` 资格、逐条预算媒体与压帧前事实保护（解决 P1-1 / P1-5）

针对第二、三轮复现的四个关键边界（`limit=1` vs `limit=50` 同一版本字段内联/延迟切换、184 KiB 含图 vs 88 B 去图计费口径差异、50 条短帧引用达 1,709 B、`data` 被帧预算清空导致 Changes 丢事实），v1.2.5 确立清晰的**统一计费 + 无状态资格 + 有界预留**机制：

1. **彻底分离「无状态公开字段可读资格」与「当次装帧是否签发 `DeferredContentRef`」**：
   - 原因：[`session-transcript-service.ts:917`](../../../omp-patch/overlay/packages/coding-agent/src/studio/services/session-transcript-service.ts) 与 [`session-archive-reader.ts:379`](../../../packages/studio-host/src/session-archive-reader.ts) 在 `relocate` 时均从原始记录重新投影，没有历史请求装帧记录；同一条 250 KiB 工具结果在 `limit=1` 页内联、在 `limit=50` 页 `deferred`，字段 `version` 完全一致。
   - **规则一 · 先分离媒体再统一计费的 `isPublicFieldReadable(block, part)`**（纯函数仅处理字段本身；会话权限与分支检查继续留在 Runtime [`session-transcript-service.ts:901`](../../../omp-patch/overlay/packages/coding-agent/src/studio/services/session-transcript-service.ts) 与 Archive [`session-archive-reader.ts:362`](../../../packages/studio-host/src/session-archive-reader.ts)）：
     - **统一计费口径（解决 184,406 B 含图对象 vs 88 B 去图公开对象的两头落空风险）**：`planFields()` 与 `isPublicFieldReadable(block, part)` **必须先分离媒体二进制像素，再对同一份去除二进制后的公开净化字段计算字节数**！因此含 184 KiB 图片但结构化公开部分仅 88 B 的字段，装帧时**直接内联保留这 88 B 并独立裁剪媒体与保留省略信息**，绝不因 184 KiB 把整块裁成 `deferred` 却在 88 B 门槛被拒读；
     - 整字段禁止（`omissions[part]` 为 `redacted` 或 `unavailable`）→ **拒绝读取（`ref?: never`）**；
     - **小脱敏对象内联禁读规则（对齐 [`transcript-budget.ts:171`](../../../packages/studio-protocol/src/contracts/transcript-budget.ts) `512 B` 门槛）**：若 `sanitizations[part]?.hasRedactions === true` 且**去除二进制后的净化公开字段**编码字节 `<= 512`，则装帧与回读均将其视为**始终内联且拒绝按地址 `readBlock`/`relocate`**（精准守护小脱敏对象 `UNAVAILABLE` 负向安全契约，同时**完整保留** [`session-archive-reader.test.ts:587`](../../../packages/studio-host/test/session-archive-reader.test.ts) 对普通公开短正文的重定位能力）；
     - 其余公开净化字段（含 `> 512 B` 的局部脱敏对象、或分离 `media` 后的公开 `data`）均具备读取资格，且**永远只返回已净化的公开投影**。
   - **规则二 · 当次装帧决策（`fitTranscriptFrame()`）**：仅负责决定**当前这一页响应**是内联该字段还是签发 `DeferredContentRef`（`previousVersion` 仅用于版本变更校验，不充当装帧凭据）。
2. **解耦「字段级净化标注（`sanitizations`）」与「整字段省略状态（`omissions`）」**：
   ```ts
   // packages/studio-protocol/src/contracts/conversation.ts
   export interface FieldSanitizationNote {
     /** 公开投影内存在已脱敏的敏感键（readBlock 仅返回已脱敏公开投影，绝不回读原秘密）。 */
     readonly hasRedactions?: true;
     /** 公开投影内已剥离超限图片或二进制载荷（audio/resource.blob）。 */
     readonly mediaStripped?: true;
     /** 公开投影内存在因超深度或非 JSON 值被净化的子字段。 */
     readonly unsupportedStripped?: true;
   }

   // ConversationContentBlock 新增独立只读字段：
   // readonly sanitizations?: Partial<Record<ContentPart, FieldSanitizationNote>>;
   //
   // ContentOmission 保持严格三态不变，100% 守住编译期 ref?: never 安全不变量：
   export type ContentOmission =
     | { readonly state: "deferred"; readonly ref: DeferredContentRef }
     | { readonly state: "unavailable"; readonly reason: UnavailableReason; readonly ref?: never }
     | { readonly state: "redacted"; readonly ref?: never };
   ```
   - 小对象局部脱敏或剥离单张超限图时，写入 `sanitizations[part]`，**不写 `omissions[part]` 也不置旧 `truncated: true`**；整字段禁止或不可序列化时才写 `omissions[part]`（`ref?: never`）。
3. **逐条编码预算的媒体摘要保护（取消 `< 1 KiB` 矛盾承诺）**：
   - 实测 50 条最短 `computerFrame` 引用加 3 个计数已达 **1,709 B**，不能同时承诺保留全部 50 条引用且摘要 `< 1 KiB`；
   - 在 `toolShell()` / `fitTranscriptFrame()` 中，**固定保留轻量计数**（`mediaSummary`: `{ inlineCount, omittedCount, totalCount, frameRefTotal, frameRefsOmitted?, reasons? }`），再对 `computerFrames` 引用**逐条按编码字节预算装入**（明确单块摘要上限，例如 `2 KiB`）；超出摘要预算的公开引用标明 `frameRefsOmitted`（区分“像素未内联”“引用未全量内联但可经 `readBlock` 读回公开引用”与“媒体确实丢失”，对齐 [`ComputerToolMedia.tsx:9`](../../../apps/renderer/src/computer/ComputerToolMedia.tsx)）；
   - `applyHydratedOverlay` 按稳定身份（`frameId` / `digest` / 原始索引）合并媒体，绝不盲目覆盖。
4. **压帧前同时保护最小 `async` 与有界 `changesSummary`**：
   - `toolShell()` 在压缩超大 `toolResult.data` 时，除媒体摘要外，**同步保护两项极小结构化事实**：
     1. 最小后台身份 `{ async: { state, jobId } }`（防后台占位被误解释为终态成功）；
     2. 有界已确认变更摘要 `changesSummary`（含确认状态、文件、操作、增删行与不完整标志，见 §6.2），使 `SessionChanges` / `ChangesDockMeter` 在 800 KiB 同轮正文挤压 `data` 为 `deferred` 时依然准确，绝不倒退回旧参数猜测。

### 5.4 生命周期感知输出选择、完整缓存键、多块用户消息按位合并与零静默裁切

1. **生命周期感知文本输出真值（修复后台占位 `"started"` 倒挂）**：
   - 抽离唯一函数 `resolveToolTextOutput(tool, hydrated)`（Phase A 先在非 MCP 全部直读点落地，Phase C 归口进 `NormalizedToolEnvelope`）：
     - **运行中（含后台占位 `pending` 状态）**：优先返回最新实时流 `tool.output`；仅当 `tool.output === undefined` 时回退占位 `tool.result?.output` / `xdevOutput`；**运行期绝不用旧 `hydrated.output` 覆盖实时流**；
     - **业务终态（`succeeded` / `failed` / `aborted` / `missing`）**：优先使用缓存键与当前版本/范围完全匹配的 `hydrated.output` → 其次 `tool.result?.output`（显式区分 `""` 与 `undefined`，承接 [`conversationStore.ts:514`](../../../apps/renderer/src/conversation/conversationStore.ts) 状态-only 保底规则）→ 最后回退 `tool.output` / `xdevOutput`；
     - **Phase A 直读点清扫范围与 Plan 保护**：改造 `toolFields()`、`ReadBody:514`、`GrepBody:937`、`GlobBody`、`BatchChain.tsx:295`（`Think`）与 `askAnswer`；**显式排除未净化 MCP 历史正文展开及旧端详情不完整包装工具的回退**；[`ConvoTranscript.tsx:203`](../../../apps/renderer/src/conversation/ConvoTranscript.tsx) 计划提取严格保留上游 [`agent-session.ts:2681`](https://github.com/can1357/oh-my-pi/blob/a5f826f1852f60006122faf97da8a784dee50396/packages/coding-agent/src/session/agent-session.ts) `preparePlanForReview` 的结构化 `details.planContent` 与先前写入的计划文件优先级，**绝不用短文本回执 `"Plan ready for review."` 覆盖计划正文**（纳入 [`PlanSaveAndQuit.test.tsx:184`](../../../apps/renderer/src/deck/PlanSaveAndQuit.test.tsx) 回归），并严守 `out://` 正式答复优先级不变。
2. **保留完整缓存寻址键 `[access.key, target.location, version]` 与固定三槽位 `useHydratedTool`**：
   - 核验 [`expandedBlocksCache.ts:20-23`](../../../apps/renderer/src/content/expandedBlocksCache.ts) 与 [`TruncatedBlockBar.tsx:35`](../../../apps/renderer/src/content/blocks/TruncatedBlockBar.tsx)：现有 `access.key` 已编码 `[ownerId (client), sessionId, agentId, childSessionId]`，`target.location` 含 `itemId`、`blockIndex`、`toolCallId`、`part`；
   - 从 `TruncatedBlockBar.tsx` 抽离共享 `blockHydrationController` 时，**100% 保留完整键 `JSON.stringify([access.key, target.location, version])`**（严禁缩水为漏掉 `client` / `agentId` / `childSessionId` / `blockIndex` 的五元组），换代、换分支或遇到无版本旧端重定位时均取消在途旧请求、严隔离不同 client/子会话缓存；
   - `useHydratedTool(tool)` 使用固定三槽位（`arguments` / `output` / `data`），绝不在动态数组循环内调 Hook；`<= 256 KiB` 原地水合，`> 256 KiB` 转 `TranscriptDocument`，严禁自动预拉。
3. **ViewModel 保留不可变用户块序列 + 多块按 `blockIndex` 原位合并（解决不可逆换行拼接）**：
   - 核验 [`conversationViewModel.ts:155,277`](../../../apps/renderer/src/conversation/conversationViewModel.ts)：现有 `messageText()` 把多段文本用 `\n` 拼接成单一字符串，变换不可逆——例如 `["A\n", "", "B"]` 与 `["A", "", "\nB"]` 会投影出完全相同的 `TimelineRow`，无法区分第二块恢复为 `X` 后应为 `A\n\nX\nB` 还是 `A\nX\n\nB`！
   - 修复方案：在 `conversationViewModel.ts` 的用户 `TimelineRow` 中直接引用**不可变的原始块序列**（或含非文本占位的索引区间表）；`ConversationItemView` 展开任一 `blockIndex` 时，按原始块位置原位合并恢复值，**渲染与复制严格消费同一次合并结果**（保留准确换行、相邻文本与 `unavailable` 图片占位）。
4. **消除前端静默裁切与生产端正向确认参数完整性**：
   - `BashBody` 显式展示 `bashDisplay(output).truncated` 与 `outputIncomplete` 提示条；
   - `FindBody`（`.slice(0, 50)` / `.slice(0, 20)`）、`CoordinationBody`（`.slice(0, 50)`）、`MediaList`（`.slice(0, 8)`）增加显式「显示剩余 N 项」本地分页展开；
   - `TOOL_ROWS_MAX = 1500` 的 `<OmittedRows>` 旁直连「独立窗口查看」或 `<OmpResourceChip uri="artifact://..." readOnly />`；
   - [`shrinkToBudget()`](../../../omp-patch/overlay/packages/coding-agent/src/studio/services/conversation-sanitizer.ts) 多轮缩减时保留核心骨架，避免超限后丢掉整份参数。压帧和恢复的原样证明遵守下述规则。

#### 5.4.1 原样证明的比对对象

**`argumentsVerbatim?: true` 表示当前调用公开的完整参数与最终交给工具的参数一致，且未经过脱敏、替换、裁剪或改写。** 比对完整参数值，命令字符串保留全部空白、换行和路径。只看 `truncated` 或只核对公开字节无法证明这一点。

- [SDK](https://github.com/can1357/oh-my-pi/blob/a5f826f1852f60006122faf97da8a784dee50396/packages/coding-agent/src/sdk.ts) 在 Studio 之前就可能替换敏感值或限制超时。[调用开始事件](https://github.com/can1357/oh-my-pi/blob/a5f826f1852f60006122faf97da8a784dee50396/packages/agent/src/agent-loop.ts) 给出可观察参数，[执行前准备](https://github.com/can1357/oh-my-pi/blob/a5f826f1852f60006122faf97da8a784dee50396/packages/agent/src/agent-loop.ts) 和[嵌套工具包装器](https://github.com/can1357/oh-my-pi/blob/a5f826f1852f60006122faf97da8a784dee50396/packages/coding-agent/src/extensibility/extensions/wrapper.ts) 还可能改变实际入参。合成标记实验中，Studio 未截断，完整回读与可观察值相同，却与执行前准备值不同。
- [主目录缩写](../../../omp-patch/overlay/packages/coding-agent/src/studio/services/conversation-sanitizer.ts) 也会使绝对路径与字面 `~/` 产生相同公开文本、[`version` 和 `ref`](../../../packages/studio-protocol/src/contracts/transcript-budget.ts)。版本标识公开字段内容，不能替代原样证明。

| 环节 | 证明的签发、传递与撤回 |
| --- | --- |
| 执行边界 | 仅由能确认上游转换及最终入参的生产方给出肯定结论。最终参数未确定、发生替换或无法判断时省略标志。持久化仅附带与该调用绑定的证明，不为比对额外记录、传输或在 Renderer 恢复私有参数。 |
| Live、历史与归档 | `tool.started`、历史 `toolCall` 和[嵌套调用折入](../../../apps/renderer/src/conversation/conversationStore.ts) 只传递该调用已有的证明。后续投影一旦改写就撤回。旧 JSONL 没有上游证据时，新版 Host 也不能自行补签。 |
| 压帧与回读 | [`compactBlock()`](../../../packages/studio-protocol/src/contracts/transcript-budget.ts) 或 `shrinkToBudget()` 以预览替换参数时撤回预览的证明。完整公开值保留其独立证明。[`readBlock`](../../../packages/studio-protocol/src/contracts/conversation.ts) 在 `part === "arguments"` 时可返回针对该完整版本的证明，单个分片不能启用预填。 |
| 水合与缓存 | 仅在参数完整、调用与字段版本匹配且当前来源明确确认原样时，才派生 `env.argsComplete === true`。分片中证明缺失或不一致、换源、换代及缓存仅有文本时，撤销操作资格。不得沿用上一来源或另一调用的证明。 |
| 用户操作 | 缺证明时仅能查看、复制允许公开的内容。Phase C 预填还须通过 §7.3 的策略判断，Phase D 重跑另须满足 §10.1 的终态、目标核验与确认要求。 |

### 5.5 `!/$` 执行单元的诚实验收范围

核验 [`bridge-dispatcher.ts:778`](../../../omp-patch/overlay/packages/coding-agent/src/studio/bridge-dispatcher.ts)、`bash-runner.ts:345` 与 `WorkbenchCanvas.tsx:2208` 确认：`session.execute` 在会话空闲时执行并直接写入 JSONL（无 `onRecorded` 实时推送），UI 依靠执行回执触发刷新；且 `conversation-live-projector.ts:662` 会跳过没有 `entryId` 的扩展消息。因此仅改 `conversation-visibility.ts` 角色映射**无法**凭空产生执行中的流式推送。

**v1.2.5 诚实范围约定**：
- **Phase B/C 验收口径**：统一三路对 `bashExecution`/`pythonExecution` 的角色映射与渲染语义，保证 `!/$` **回执后即时显示、刷新/重开历史与冷归档仅保留单条（零重复、零丢失）且完整呈现 `excludeFromContext` 提示**；
- **执行中流式 `!/$`（可选远期需求）**：若后续确实需要 `!/$` 运行中途实时流式输出，须单独设计显式事件源、稳定 `entryId` 与回执落盘去重协议，不与本轮角色修复混淆。

---

## 6. 支柱三 · 稳定 `ToolView`、不可变 `NormalizedToolEnvelope` 与 11 域纯/视图分离适配体系

在 `apps/renderer/src/conversation/tools/` 下瓦解 4,091 行巨石（`toolMeta.ts` 2,052 行 + `ToolBody.tsx` 2,039 行），建立**入参/结果隔离、兄弟卡零抖动、卡片展示与落盘变更严格分治**的插件化子系统。

### 6.1 兄弟 `ToolView` 身份稳定化与 `NormalizedToolEnvelope`

实测复现确认：[`buildPersistedTimelineRow`](../../../apps/renderer/src/conversation/conversationViewModel.ts)（`L283`）在同消息仅工具 A 收到流式更新时，会重新映射整条消息并给未变动的兄弟工具 B 构造全新的 `ToolView` 对象引用，单靠 `WeakMap<ToolView, NormalizedToolEnvelope>` 无法阻止兄弟卡重复解析！

**双层零重算方案**：
1. **稳定化 `ToolView` 身份（[`conversationViewModel.ts`](../../../apps/renderer/src/conversation/conversationViewModel.ts)）**：先按会话及所属消息隔离缓存，再在行级投影中按 `(callRef, resultRef, liveToolRef, turnOpen)` 引用元组缓存每个工具的 `ToolView` 实例；当同消息仅工具 A 的 `liveTool` 变化时，兄弟工具 B **100% 复用上一次的 `ToolView` 对象引用**；
2. **基础封包缓存 + 纯解析器输入级缓存**：
   - 无水合叠加的基础封包使用 `WeakMap<ToolView, NormalizedToolEnvelope>`；
   - 存在水合覆盖时，在 `ToolBody` 内经 `useMemo(() => applyHydratedOverlay(baseEnv, hydrated), [baseEnv, hydrated])` 生成水合封包（且按稳定身份合并保留媒体）；
   - 高开销纯解析器（`inlineDiff`、`grep.displayContent` 树、`ast_edit` 渲染树）额外以**输入字符串/字段值与高亮配置**作为有界 LRU 键，避免任何上层对象重建引发重复解析。

```ts
// apps/renderer/src/conversation/tools/envelope.ts

export interface NormalizedOutputMeta {
  readonly truncation?: {
    readonly direction?: "head" | "tail" | "middle";
    readonly truncatedBy?: "lines" | "bytes" | "middle";
    readonly totalLines?: number;
    readonly totalBytes?: number;
    readonly outputLines?: number;
    readonly elidedLines?: number;
    readonly elidedBytes?: number;
    readonly shownRange?: { readonly start: number; readonly end: number };
    readonly headRange?: { readonly start: number; readonly end: number };
    readonly tailRange?: { readonly start: number; readonly end: number };
    readonly artifactId?: string;
    /** 上游 artifact 仅保存首尾样本时存在，UI 据此显示「查看首尾样本」而非「打开完整日志」。 */
    readonly artifactElidedBytes?: number;
    readonly nextOffset?: number;
  };
  /** 上游 OutputMeta.pagedSource 原生为布尔 true（搭配 truncation.nextOffset / source 展示，不虚构未知总数）。 */
  readonly pagedSource?: true;
  readonly source?: { readonly type: "path" | "url" | "internal" | "report"; readonly value: string };
  readonly columnTruncated?: {
    readonly maxColumn: number;
    readonly unit?: "bytes" | "chars";
    readonly artifactId?: string;
    readonly artifactElidedBytes?: number;
    readonly lines?: { readonly first: number; readonly last: number };
    readonly selectorBase?: string;
    readonly rawByteCap?: number;
  };
  /** 源自 BashToolDetails.outputIncomplete：shell 提前中断交付输出时最高优先提示「采集不完整」。 */
  readonly outputIncomplete?: boolean;
  readonly minimized?: {
    readonly filter: string;
    readonly inputBytes?: number;
    readonly outputBytes?: number;
    readonly artifactId?: string;
  };
  readonly limits?: {
    readonly matchLimit?: { readonly reached: number; readonly suggestion?: number };
    readonly resultLimit?: { readonly reached: number; readonly suggestion?: number; readonly requested?: number };
    readonly headLimit?: { readonly reached: number; readonly suggestion?: number };
  };
  readonly diagnostics?: {
    readonly summary: string;
    readonly messages: readonly string[];
    readonly errored?: boolean;
    readonly server?: string;
  };
  readonly artifactError?: string;
}

export interface NormalizedToolEnvelope {
  readonly tool: ToolView;
  readonly kind: ToolKind;
  readonly status: ToolStatus;
  readonly isLive: boolean;
  readonly isError: boolean;
  readonly xdevTool?: string;
  /** 严格隔离：仅包含工具入参（xdev 已解包 xdev.args），绝不混入结果字段 */
  readonly args: Readonly<Record<string, JsonValue>>;
  /** 仅完整参数具备当前调用、版本与来源的执行边界原样证明时为 true，见 §5.4.1。 */
  readonly argsComplete: boolean;
  /** 严格隔离：仅包含执行结果详情（xdev 已合并 xdev.inner；水合后按稳定身份保留原媒体） */
  readonly result: Readonly<Record<string, JsonValue>>;
  /** 生命周期感知输出真值：运行中优先 tool.output（防后台占位倒挂），终态优先版本匹配 hydrated -> result.output -> tool.output */
  readonly textOutput: string | undefined;
  /** 统一解析上游 OutputMeta（含顶层 write/edit.diagnostics 归一化与 artifactElidedBytes/headRange/tailRange/pagedSource） */
  readonly outputMeta?: NormalizedOutputMeta;
  /** 优先读取运行态整组替换后的 live workTape，终态严格切至 result.data 投影 */
  readonly workTape?: WorkTapeDetails;
  readonly decline?: ToolDeclineNotice;
  readonly omittedFields?: readonly OmittedField[];
  readonly sanitizations?: Partial<Record<ContentPart, FieldSanitizationNote>>;
  readonly hydratedParts?: ReadonlySet<ContentPart>;
}
```

### 6.2 卡片尝试展示 vs. 压帧前 Changes 摘要与落盘事件去重（解决 P1-5）

核验 [`tools/details/resolve.ts:19`](https://github.com/can1357/oh-my-pi/blob/a5f826f1852f60006122faf97da8a784dee50396/packages/coding-agent/src/tools/details/resolve.ts)、[`tools/details/tool-commands.ts:3`](https://github.com/can1357/oh-my-pi/blob/a5f826f1852f60006122faf97da8a784dee50396/packages/coding-agent/src/tools/details/tool-commands.ts) 与 [`tools/details/bash.ts:56-68`](https://github.com/can1357/oh-my-pi/blob/a5f826f1852f60006122faf97da8a784dee50396/packages/coding-agent/src/tools/details/bash.ts) 确认两项真实约束：
- 上游 `ResolveDetails`（`sourceToolName`/`label`/`sourceResultDetails`）与嵌套 `ToolCommandRenderDispatch` **均不携带原预览调用的 `toolCallId`**，无法靠文件名或 label 猜回源预览调用；Bash 的 `toolCommands`（内嵌工具调用）与 `changes`（文件系统观察，[`commandFileChanges`](https://github.com/the-snowpear/omp-studio/blob/e4d9cf27eb9600a0bfb328244d21ffce0bb0489a/apps/renderer/src/conversation/toolMeta.ts) 读取该数组）是两个独立数组；
- 实测 800 KiB 同轮正文叠加 250 KiB 单文件 diff 压帧后，`perFileResults`/`applied`/`toolCommands` 会被裁成 `{}` + `deferred`，单靠卡片内局部展开无法喂给 `SessionChanges` / `ChangesDockMeter`！

据此建立**前后端协同的两层隔离体系**：

1. **压帧前有界变更摘要（Phase B 契约，在 `toolShell()` 保护）**：
   - 在完整公开结果压缩前，**先按来源去重**（上游 [`tools/file-changes.ts:84`](https://github.com/can1357/oh-my-pi/blob/a5f826f1852f60006122faf97da8a784dee50396/packages/coding-agent/src/tools/file-changes.ts) 记录单次调用内同一路径的首尾净变化，改回原值会消失；绝不把父级净变化与嵌套子调用重复相加），再生成并保护有界 `changesSummary`（含 `state: "confirmed" | "preview" | "empty" | "incomplete"`、`files: readonly { path, op, add?: number, del?: number, replacements?: number, partial? }[]`、`omittedFiles?: number`；当 [`ast-edit.ts:528`](https://github.com/can1357/oh-my-pi/blob/a5f826f1852f60006122faf97da8a784dee50396/packages/coding-agent/src/tools/ast-edit.ts) 仅有替换数而无 diff 行数时，允许 `add`/`del` 为未知）；
   - **明确区分三种空态**：① 无变更字段（非写文件工具）；② 权威空数组 `perFileResults: []`（`state: "empty"`，0 变更）；③ 字段因预算被裁剪或部分未知（`state: "incomplete"`，界面显式标明「部分/未知」，**严禁回退到提交 `args` 还原已落盘事实**）。
2. **纯非 React 变更提取器（`apps/renderer/src/conversation/tools/extractChanges.ts`，零 React 导入）**：
   - 专门服务 `sessionDiff.ts`、`turnChanges.ts`、`SessionChanges` 与 `ChangesDockMeter`（优先消费完整 `result.data`，当 `data` 被 `deferred` 裁剪时消费压帧前保护的 `changesSummary`）；
   - **4 条铁律**：
     1. 仅统计**已确认落盘**的文件修改：`edit.perFileResults` 中 `isError: true`、带 `displayErrorText`、或**单独出现 `errorText`（保留 [`toolMeta.ts:1178`](https://github.com/the-snowpear/omp-studio/blob/e4d9cf27eb9600a0bfb328244d21ffce0bb0489a/apps/renderer/src/conversation/toolMeta.ts#L1178) 现有行为）**的失败文件严禁计入 Changes，仅将其余成功文件标为 `partial: true`；
     2. 权威空数组 `perFileResults: []` 绝不从提交 `args` 伪造回退变更；
     3. `ast_edit` 预览态（`applied: false`）绝不计入 Changes；
     4. **按来源前置去重 + 可实现的落盘事件身份**：顶层调用以 `(sessionScope, itemId, toolCallId)` 为唯一身份，Bash 嵌套调用追加 `dispatchIndex`（`(sessionScope, itemId, toolCallId, dispatchIndex)`，**限定 `dispatchIndex` 仅在同一结算快照内稳定**——因 [`tools/bash.ts:887`](https://github.com/can1357/oh-my-pi/blob/a5f826f1852f60006122faf97da8a784dee50396/packages/coding-agent/src/tools/bash.ts) `ToolCommandRecorder.list()` 过滤空位，运行中后到的较早调用可能改变数组下标）；生成摘要前统一消除父级 `bash.changes` 净变化与嵌套 `toolCommands` 的同源叠加；*若未来确实要求预览调用与后续 `resolve` 1:1 关联，须由上游生产者显式产出关联 ID，不做猜测匹配*；
   - **7 项必过回归用例**：① `ast_edit 预览 → reject`（0 变更）；② `ast_edit 预览 → 部分落盘（含 isError: true 与仅替换数无行数）`；③ `Bash 嵌套 resolve → 父工具失败`；④ **单次调用写同一路径两次**与**写回原值（净变化消失）**；⑤ **两次独立调用写同一路径**；⑥ **嵌套部分失败（含单独 `errorText`）**；⑦ **大 diff 被帧预算裁剪后，卡片未展开与展开后 Changes 统计保持稳定一致**。
3. **React 展示适配器注册表（`apps/renderer/src/conversation/tools/registry.ts`）**：
   - `adapters/edit.tsx` 完整展示所有 `perFileResults`（含失败文件独立红底分栏）与 `ast_edit`「待确认预览」徽章，与 Changes 统计彻底解耦。

### 6.3 11 个高内聚领域适配器（告别 24 工具大杂烩，43 工具全对齐）

不再为了凑文件数把 24 个不相关工具塞进一个 `memoryAndMeta.tsx`——按真实业务语义拆为 **11 个清晰的高内聚领域适配器**：

**协议路由升级（`resolveToolKind`）**：
- `read` / `write` 根据 `args.path` 路由 `mr://` → `gitlab`、`proc://` → `process`、`agent://` → `agent_message`、`omp://` → `documentation`、**新增 `cfg://` → `config`**；
- 新增 `reject` 注册（与 `resolve` 共用视图逻辑）；兼容 `xdev`（`powershell` → `bash`、`mcp__*` → `mcp`）与上游 `NAME_TO_KIND`。

| 适配器文件 | 覆盖工具与协议 | 上游 OMP v19.5.0 关键真值对齐 & 安全/视觉策略 |
| --- | --- | --- |
| `adapters/filesystem.tsx` | `read`、`write`、`documentation`（`omp://`）、`config`（`cfg://`） | `read` 接通 `displayContent.lineNumbers`（跳段行号）、对象型 `summary`（`lines`/`elidedSpans`/`elidedLines`）、`conflictCount`、`displayReadTargets`、`ReadUrlToolDetails`；`write` 修正 `madeExecutable` + `diagnostics`；`cfg://` 解包 `result.cfg`（`CfgReadDetails` / `CfgWriteDetails`）；Markdown 用 `preset="tool-output"`。 |
| `adapters/edit.tsx` | `edit`、`ast_edit`、`resolve`、`reject` | 卡片展示全部 `perFileResults[]`（含失败文件独立红底分栏，与 `extractChanges.ts` 严格分离）、`diffOmitted`、`checkoutNotice`、`diagnostics`；`ast_edit` 接通 `totalReplacements`/`filesTouched`/`fileReplacements[]`/`displayContent`/`parseErrors`/`applied`（`applied: false` 显式标「待确认预览」）；`resolve`/`reject` 修正 `action === "apply"` vs `"discard"` 并展示 `sourceResultDetails`。 |
| `adapters/search.tsx` | `grep`、`ast_grep`、`glob`、`find` | `grep`/`ast_grep` 解析 `displayContent` 为带 Shiki 高亮与可点击行号跳转的分组匹配树；**严格区分 `Grep` 命中文件数（`fileCount`）与 `AST Grep` 扫描文件数（`filesSearched`）**，不互相替代；`glob` 补 `timedOut`/`missingPaths`；`find` 补 `lexicalFallback`/`coverage`/`timeout` 与显式「显示剩余 N 项」。 |
| `adapters/shell.tsx` | `bash`、`eval`、`debug`、`lsp` | `bash` 显式渲染 `bashDisplay.truncated` / `outputGap` 提示条 + 吸顶 `$ command` + 独立复制与「预填至终端草稿（不自动执行）」+ 实时单行折叠 `workTape` 胶囊 + `ShellView` + `CommandChanges`；`eval` 补 `language`/`actions`/`notice`/运行期代码（保留 v18.x 顶层 `statusEvents` 最小兼容）；`debug` 结构化渲染 `DebugSessionSnapshot` + `textOutput`；`lsp` 接通 `serverName`/`action`/`success`/`request` + `textOutput`。 |
| `adapters/agents.tsx` | `task`、`wait`、`process`（`proc://`）、`agent_message`（`agent://`）、`hub`、`vibe` | `task` 从 `SingleResult` 的 `aborted`/`error`/`exitCode` 推导状态，修 `batchSummary` 读 `results`/`progress` 计数，展示 `StructuredSubagentOutput` 与 `taskSteps`；`proc://`/`agent://` 解包 `result.proc`/`result.message`，消除 `daemons.slice(0, 50)` 静默裁切；`vibe` 接通 `screens: VibeScreenSnapshot[]`、`spawned`/`wait`/`send`/`killed`。 |
| `adapters/forge.tsx` | `github`、`gitlab` | 共享 Forge 状态与日志展示组件；`github` 补齐 `checkouts`/`failedJobs` 与 Markdown 正文渲染；**两者 Markdown 显式使用 `preset="forge-content"`**。 |
| `adapters/mcp.tsx` | `mcp`（全部 `mcp__*` 工具） | **Server 徽章优先取结构化 `result.serverName` / `result.mcpToolName`（绝不按首个 `_` 瞎切）**；与 Phase B 单一公开投影原子交付（旧端缺失净化保证时保守降级）；正文与兜底一律使用受限 `preset="mcp-content"`（`files: false, resources: "none"`）或纯文本，阻断 `[Resource: artifact://...]` 行内/Markdown 内部读取；一等公民渲染单一净化后的 `structuredContent`（`JsonTree`）与 `rawContent: MCPContent[]`（图像来自受预算单一 `media` 槽、音频/嵌入 `blob` 仅呈元数据、外链图片走 `ImageView`）。 |
| `adapters/memory.tsx` | `retain`、`recall`、`reflect`、`memory_edit`、`learn` | `recall`/`reflect` 渲染 `env.textOutput`（`preset="tool-output"`），仅真无结果时显示 0 matches；`retain` 读 `result.count` 与入参对象数组 `args.items`；`memory_edit`/`learn` 完整展示操作摘要与正文。 |
| `adapters/planningAndGoal.tsx` | `goal`、`todo`、`ask`、`propose`、`think` | `goal` 解包嵌套 `result.goal` + `remainingTokens` + `completionBudgetReport`（兼容旧端脱敏值优雅隐藏）；`todo` 补 `details`/`notes`/`uncommitted`；`ask` 保留旧 `selectedOptions` 最小兼容；`think` 保持安静左竖线风格。 |
| `adapters/automationAndMedia.tsx` | `browser`、`computer`、`web_search`、`inspect_image`、`generate_image`、`tts` | `computer` 接通 `ComputerPreludeDetails`（`backend`/权限/`readOnly`/`value`/`error`）+ `textOutput` + 区分帧引用与可取回像素；`browser` 补齐 `textOutput` 与观测字段；`web_search` 完整展示查询与引用；媒体类工具消除 8 图静默裁切。 |
| `adapters/metaAndMisc.tsx` | `checkpoint`、`rewind`、`security_scan`、`context_notes`、`new_context`、`manage_skill`、`yield`、`report_issue` 及未知工具 | 全部走增强版 `FallbackToolBody`（同时渲染 `Args` + `Result Data` + `textOutput`，不再被 `summary` 吞掉），按工具补齐少量结构化徽章。 |

### 6.4 `toolMeta.ts`（101 导出 / 32 消费方）6 域拆分与平滑兼容门面

| 新领域模块（均为纯非 React TS 模块） | 迁入的核心导出 | 主要消费方 |
| --- | --- | --- |
| `conversation/filePathMeta.ts` | `fileBase`、`splitDisplayPath`、`stripFileSelector`、`extractEditInputPaths`、`resolveFileIconMeta`、`extractFileLineNumber`、`openableToolFilePath`、`toolHeaderFileTarget`、`toolHeaderFileMeta`、`toolFilePath` | `ActivityLine`、`ChangesPanel`、`TurnDiffCard`、`GitCommitGraph`、`GitStatusPanel`、`toolCodeHighlight`、`preview/surfaces` |
| `conversation/turnChanges.ts` | `editDiffRows`、`editDiffStats`、`appliedEditResults`、`commandFileChanges`、`toolDiffStats`、`collectTurnFileChanges`、`listSessionChangeTurns`、`sessionChangeScope`（消费纯模块 `tools/extractChanges.ts`） | `SessionChanges`、`ChangesDockMeter`、`TurnDiffCard`、`sessionDiff`、`ConvoTranscript` |
| `conversation/subagentMeta.ts` | `SubagentView`、`SubagentHubTarget`、`isRealSubagentId`、`resolveSubagentHubTarget`、`subagentCardKey`、`collectAgents`、`parseTaskBrief`、`taskJobs`、`saPill` | `AgentDetailPanel`、`agentDockActions`、`agents/hub/*`、`SubagentHover*`、`SubagentMetrics`、`WorkbenchCanvas`、`pageIntents` |
| `conversation/todoState.ts` | `TodoStatus`、`TodoTask`、`TaskProgress`、`TodoPhaseGroup`、`groupTodosByPhase`、`collectLatestTodos`、`sessionTaskProgress` | `TaskProgressDock`、`WorkbenchCanvas`、`BatchChain` |
| `conversation/planExtraction.ts` | `isPlanProposeTool`、`isPlanArtifactPath`、`planProposalRawTitle`、`planArtifactWriteContent`、`collectLatestPlanDocument`、`collectPlanProposal`（从 `NormalizedToolEnvelope` 提取，迁移 `ConvoTranscript.tsx:203`） | `ConvoTranscript`、`WorkbenchCanvas`、`ConversationItemView` |
| `conversation/toolMedia.ts` & `askMeta.ts` | `computerToolMedia`、`hasComputerMedia`、`toolImages`、`askQuestionText`、`askFormRows`、`askAnswer`、`isAskPending`、`toolDeclineNotice`、`toolActionsView` | `ComputerToolMedia`、`ToolImageThumbs`、`BatchChain`、`ToolBody` |

- `toolMeta.ts` 瘦身为约 80 行兼容 re-export 门面，保持 32 个既有消费方零破坏；`agentTestRuns.ts`、`sessionDiff.ts` 与 `ConvoTranscript.tsx:203` 同步迁出对旧 `toolFields()` 的依赖。
- `ToolBody.tsx` 瘦身为约 100 行薄门面：负责 `ToolCardLive.Provider`、固定槽位 `useHydratedTool(tool)`、`DeclineNotice`、运行期 `askPreview`、注册表 `adapter.Body`、`ToolOutputMetaFooter`（挂载 `OmpResourceChip`）与 `ToolMedia`。

---

## 7. 视觉样式体系、交互细节与动效/性能约束

本节把第 2.2 节已锁定的产品视觉规格落为可直接实施的组件结构、样式令牌、核心算法与安全/性能红线，统一由新建样式表 **`apps/renderer/src/conversation/tools/toolCards.css`** 承载，并与新版正文 [`content.css`](../../../apps/renderer/src/content/content.css) 共享同一套设计语言。

### 7.1 展开态行动工具卡统一解剖结构（`ToolCardFrame`）

在 `apps/renderer/src/conversation/tools/primitives.tsx` 中新增唯一容器原语 `<ToolCardFrame>`，全部行动工具适配器复用该外壳：

```text
┌─ [图标/Spinner] 工具名 · 细节/路径 ── [实时子阶段 · 4s] [+N −M] [∨] ─┐ ← .tl-row（失败保持全行红 .is-error）
│ ┌───────────────────────────────────────────────────────────────────┐ │
│ │ .tc-head (min-height: 30px, background: var(--surface-2))         │ │
│ │  [状态/退出码] [精确耗时] [精简中文元信息] [局部脱敏轻徽标]         │ │
│ │                              [填入终端草稿][折行][复制][拉大][浮窗] │ │
│ ├───────────────────────────────────────────────────────────────────┤ │
│ │ [可选 · .tc-error-banner / .tc-policy-notice]（失败/拦截首行摘要）  │ │
│ │ [可选 · .tc-sticky-cmd]（仅 Bash：吸顶锁定 $ command + 复制命令）   │ │
│ │ [主内容区 .tc-viewport · 默认上限 280–320px，展开更高切 65vh]       │ │
│ │   • 顶部可选 .tc-head-elided（按精确缺口坐标或旧端通用截断文案）     │ │
│ │   • 代码行号 / 行内字符级 Diff / 高亮匹配树 / MCP 三层内容           │ │
│ │   • 超出限高时底缘 .is-overflowing 柔和 mask-image 渐隐             │ │
│ ├───────────────────────────────────────────────────────────────────┤ │
│ │ [底栏 · .tc-footer，仅在存在省略/OutputMeta/诊断时出现]             │ │
│ │   • 原地展开条（归位至主体底缘，点击原地升级主体，不再上方叠 <pre>） │ │
│ │   • ToolOutputMetaFooter（区分完整日志/首尾样本/来源分页 + 折叠 LSP）│ │
│ └───────────────────────────────────────────────────────────────────┘ │
└───────────────────────────────────────────────────────────────────────┘
```

- **思考卡（`ThinkCard`）视觉区分**：不套 `.tc-frame` 边框与底色，保留 `.think-card` 细左竖线与 `--text-3` 柔和文字；顶部新增超轻透明操作条（`.think-tools`）提供「思考耗时 + 一键复制 + 展开更高/独立浮窗」。
- **视觉令牌与动效门禁（[`tokens.css`](../../../apps/renderer/src/styles/tokens.css) + [`check-renderer-motion.mjs`](../../../scripts/check-renderer-motion.mjs)）**：
  - 圆角 `--r-6` / `--r-4`，边框 `1px solid var(--border)`，顶栏 `var(--surface-2)`，正文代码底 `var(--code-bg)`；
  - 全部过渡严格使用 `--dur-fast` + `--ease` 或 `--dur-slow` + `--ease-out`，严禁字面时长、裸曲线、`transition: all` 或自建 `prefers-reduced-motion`；
  - 在 `tokens.css` 亮/暗双主题段新增两对满足 WCAG AA 的行内差异高亮变量：
    - 浅色：`--diff-add-inline: rgba(19, 122, 82, 0.24);`、`--diff-del-inline: rgba(192, 39, 44, 0.22);`
    - 暗色：`--diff-add-inline: rgba(70, 185, 131, 0.34);`、`--diff-del-inline: rgba(240, 101, 104, 0.32);`
  - 修复历史样式冲突：移除 [`workbench.css:1677`](../../../apps/renderer/src/styles/workbench.css) `.tl-card .md-code-pre` 剥框规则与旧 `220px`/`180px` 死锁及 `.tc-shell` 嵌套限高规则，**完整保留 `.tl-row.is-error` 全行红与 `.batch-chain-inner` 奇偶轮次竖线规则**。

### 7.2 折叠摘要行异常角标与运行态实时反馈（`BatchChain.tsx` + `LiveElapsed.tsx`）

1. **批次折叠摘要行（[`BatchChain.tsx:632-650`](../../../apps/renderer/src/conversation/BatchChain.tsx)）**：
   - `batchSummary()` 扩展统计信号：`failedCount`、`lspErrorCount`、`policyCount`、`truncatedCount`；
   - `.batch-sum` 补齐显式展开箭头 `<Icon name="chevron-d" extra="sm batch-chev" />`（旋转使用 `--dur-fast` `--ease`），异常时行尾渲染 `.chip.red.xs`（失败）、`.chip.amber.xs`（LSP 错）、`.chip.gray.xs`（拦截/重定向）与轻量截断提示。
2. **运行态单步工具行头（`LiveElapsed.tsx` + 实时子阶段）**：
   - 透传既有协议字段 `conversation.tool.started.startedAt` 至 `LiveTool` / `ToolView`（零协议变动）；
   - 独立叶子组件 `LiveElapsed.tsx` 仅在 `running` 态挂载单个 `1s` 定时器（`tabular-nums`），**父卡 0 次重渲染**；结束后即刻切换结果精确耗时；
   - 实时子阶段 `.tl-phase`（`max-width: 180px` 省略）按优先级取 `workTape.waitingPhase` → `workTape.activeStep?.program` → `tool.progress?.message` → `task` 活跃计数。
3. **合并回复中的独立工具卡与测试定位**。第六轮在 jsdom 中复现了两条消息共用调用 ID 时点击 B 同时收起 A、B，以及定位 B 却高亮 A 的问题。
   - [合并相邻助手消息](../../../apps/renderer/src/conversation/ConversationItemView.tsx) 前，将所属消息 `itemId` 保留在各自的 `ToolView` 上。外层回复仅以[首行 ID](../../../apps/renderer/src/conversation/ConversationItemView.tsx) 标识，不能用它代替每张卡的归属。[测试记录](../../../apps/renderer/src/conversation/agentTestRuns.ts)、[列表键](../../../apps/renderer/src/conversation/AgentTestsPane.tsx)、[批次槽位](../../../apps/renderer/src/conversation/BatchChain.tsx)、[展开状态](../../../apps/renderer/src/conversation/BatchChain.tsx)、React key、缩略图跳转和卡片 DOM 定位统一使用会话范围内的 `(itemId, toolCallId)`。折入时沿用同一消息身份，工具槽位与思考槽位分开。
   - [测试面板定位](../../../apps/renderer/src/workbench/WorkbenchCanvas.tsx) 传入两个 ID。先由 [ConvoTranscript](../../../apps/renderer/src/conversation/ConvoTranscript.tsx) 根据所属消息找到目标视觉行并等待虚拟列表挂载，再由[挂载后定位](../../../apps/renderer/src/conversation/conversationReveal.ts)与[展开工具](../../../apps/renderer/src/conversation/conversationReveal.ts)按卡片自身的两个 ID 精确匹配。仅展开、滚动和高亮目标卡。未挂载、被过滤或无法唯一定位时不得点击同名卡或误报成功。

### 7.3 四大高频工具专属算法、安全护栏与交互实现

| 专项模块 | 算法与交互规格 | 性能与安全护栏 |
| --- | --- | --- |
| **行内字符级差异高亮**<br/>`tools/inlineDiff.ts` | 扫描连续成对删除块与新增块；块长相等且行数 `<= 20` 时按“公共前后缀 + 词元 LCS”提取变更区间，在 `DiffRowsView` 内叠加 `<mark className="diff-inline-del\|add">`（与 Shiki token 切片兼容）；按输入文本有界 LRU 缓存。 | 单行 `> 512` 字符、单卡成对变更 `> 200` 行或 `live === true` 时自动跳过，单帧 `< 1 ms`。 |
| **搜索命中条件居中上下文**<br/>`tools/searchSnippet.ts` | **仅当存在可靠命中区间 `[matchStart, matchEnd]` 时**，围绕首个命中词取最大 `160` 字符对称窗口（左/右裁切加 `…`）；**无可靠偏移区间时保持原行渲染与点击跳文件行号**，绝不盲目截切。 | 纯 O(1) 字符串切片，零正则回溯。 |
| **本地 + 延迟统一独立浮窗**<br/>`TranscriptContent.tsx` + `TranscriptDocument.tsx` | 扩展 `ReadAccess` 新增 `openInline(doc: { title, subtitle?, text, language? })`；[`TranscriptDocument.tsx`](../../../apps/renderer/src/content/blocks/TranscriptDocument.tsx) 同时支持远程 `readBlock` 分页与本地只读浮窗。 | 本地模式只读引用当前卡片文本，关闭即释放，不额外占用 `ExpandedBlocksCache` 16 MiB 配额。 |
| **Bash 吸顶命令与独立非 PTY 草稿 + MCP 三层排布** | Bash 在 `.tc-viewport` 顶部置 `position: sticky; top: 0` 的 `.tc-sticky-cmd`（高对比 `$ command` + 独立复制按钮）；顶栏仅在**按 §5.4.1 确认 `env.argsComplete === true` 且 `!env.decline`** 时提供「预填至终端草稿」——**预填目标必须是尚未连接活动 PTY 的独立可编辑 Renderer 草稿区**（核验 [`TerminalPane.tsx:239`](../../../apps/renderer/src/TerminalPane.tsx) 直写 PTY、[`terminalInteractions.ts:63`](../../../apps/renderer/src/terminalInteractions.ts) 直接粘贴进终端，故绝不直接调用）；上游已转换或原样证明缺失时仅允许查看与复制公开内容；WorkTape 默认单行折叠胶囊；MCP 优先取 `serverName`/`mcpToolName` 显示 `[server]` 徽章，正文强制走受限 `preset="mcp-content"`。 | 预填多行命令、带末尾换行文本或切换目标前，`api.write`、`term.paste`、带命令的终端创建均为 **0 次**；MCP 外链图片零自动请求，点击第三方同名内部 URI 内部读取次数 = **0**。 |

### 7.4 错误摘要提取规则（`extractErrorSummary`）

当 `env.isError || env.status === "failed"` 时，在 `.tc-head` 下方展示紧凑 `.tc-error-banner`（最多 2 行，超长可展开），按优先级提取可读根因：
1. `env.decline`（策略拦截/用户拒绝，复用 `.tc-policy-notice` / `.tc-user-refusal`）；
2. `edit` 拒绝类型（`errorKind`）或 `perFileResults` 首个失败文件的 `displayErrorText`；
3. `bash` 非零 `exitCode` + 去 ANSI 后末尾首个非空报错行（`Error:` / `FAIL` / `Traceback` / 末行）；
4. 通用结果 `result.error` / `result.message` / `textOutput` 首行非空摘要。

---

## 8. 支柱四 · 五层契约与实测验证矩阵（取代朴素“三路一致”断言）

v1.2.5 分五层验证。使用配对事件流、落盘 JSONL 和独立期望夹具，分别断言各阶段的可见行为。两条链路即使返回相同结果，也必须各自与预期核对。

| 验证层 | 核心断言内容 | 必含真实回归场景 |
| --- | --- | --- |
| **Layer 1 · 终态事实同构** | Runtime Transcript 与 Host Archive 分别读取配对 JSONL，对比**独立期望结构**：工具正文、结构化详情、内联图片与尺寸、`computerFrame`、`richText`/`atomReferences`、用户多块 `blockIndex` 顺序、`!/$` 单条呈现与 `excludeFromContext`、悬空 `async.running → unknown`（无匹配终态且无已确认活作业时降级）。按 §8.1 核对磁盘重开后的所属消息、正文和结果状态。 | 10 类真实工具样本 + 含 `text → image → text` 用户消息 + 含 `bashExecution`/`pythonExecution` + 活/死后台作业对照。 |
| **Layer 2 · 实时过渡与跨轮/后台状态机** | 回放配对实时事件流，断言运行中 → 后台占位 `completed (async.state="running")` → 后续 `updated` → 业务终态 `completed` → 折入持久化消息全过程卡片可见；**① 跨轮后台回放回归**（A 轮后台仍运行、B 轮未落盘 `alpha`/`alpha beta`，3 取样点 × 4 开关组合）；**② 上游持久化 + 四层复用 `toolCallId` 回归**（含真实 `AgentSession + SessionManager` 5 组事件顺序 + §8.1 的 5 组磁盘重开 + 切换会话隔离 + 移除实时缓存后的历史重建 + 主/子会话双活候选 + A/B 卡各自状态/正文/折入）；**③ 后台占位隔离回归**（占位 `started` → 仅 `changesOmitted` 元数据 → 首段正文 `progress`：Phase A 测旧端首个 `append`、Phase B 测首个 `replace` + 仅状态终态，绝不拼出 `startedprogress`）；**④ 后台早到终态单调不倒退回归**（3 种终态双序 + 新作业复用同 ID 启动）；**⑤ 仅状态终态与显式空串回归**（无文本块 / 显式 `""` / 明确正文 × 占位/终态双基线）；`WorkTape` 纯清除与连续赋新值；超帧与 Host 合并预算；96 KiB `out://` 留头；`outputGap` 重置/累积/去重；兄弟 `ToolView` 引用恒等。 | 事件顺序与磁盘重开各 5 组、跨轮回放、占位不拼增量、ID 复用串卡、早到终态不倒退、仅状态/空串完成、前台工具先完成消息后持久化、`WorkTape` 纯清除、96 KiB `out://` 留头、兄弟 `ToolView` 稳定性回归。 |
| **Layer 3 · 帧预算、统一计费回读与 MCP 安全闭环** | 实测 **800 KiB 用户正文 + 250 KiB 结构化 `data` + PNG 截图** 与 **184 KiB 含图 + 88 B 去图公开字段**（512 B vs 513 B、带图/无图、`limit=1` vs `limit=50`）：先分离媒体再按统一公开字段计费 `512 B` 门槛；**`DeferredProjectionStore` 待确认旧占位槽撤销回归**（820,004 B 占位 → 短正文 `NEW` / 空串 / 不可读终态，同时验证旧引用、`relocate` 与已开全文窗口，按 §8.2 验证新结果确认、旧回调失效与落盘前可读）；**MCP 同源样本覆盖短结果、上游预裁剪长结果（附件成功/失败）、普通 Bash / 明确嵌套 / 详情被裁 / 旧端无声明四类对比与 LSP `serverName` 反例、双向换源（同版非零偏移 / 异版 / 换源后失败，含缓存命中与已开 `TranscriptDocument` 失效）**，检查 Markdown & HTML 零自动 `<img>`，仅单一 `media` 槽允许一份内联图，其余通道/复制/缓存/可打开附件零哨兵，点击第三方同名 URI 内部读取次数 = 0；验证普通非 MCP 字段同版续读可用；**参数原样证明对照**（绝对主目录改写 vs 字面 `~/` 同版同 ref，仅具备上游证明且未改写的字面值可恢复资格。另测上游已替换、Studio 原样回读时仍禁用）。 | 旧占位槽撤销测试、绝对主目录 vs `~/` 回读原样证明测试、MCP 全场景安全测试、先去媒体再算 512 B/513 B 跨页测试、50 条帧引用逐条预算测试。 |
| **Layer 4 · 卡片尝试 vs. 落盘变更与交互安全** | 全部 11 个领域适配器的多态渲染断言（Live / 后台占位 / History）；`extractChanges.ts` 验证全部 7 项回归；**复用 `toolCallId` 的 `ShellView` 回放与测试面板回归**（分别打开/关闭/重开 A 和 B 卡核对各自 `alpha`/`beta` 轨迹，旧端无法唯一定位时显式不可用；`agentTestRuns` 与 `AgentTestsPane` 保留两条独立记录。按 §8.2 分别定位、折叠两卡，覆盖虚拟挂载与目标缺席）；用户多块消息 `ViewModel` 不可变块序列验证两例换行边界（`["A\n","","B"]` vs `["A","","\nB"]`）及多块乱序返回、图片位置、尾文、复制一致性与双同 ID 子会话缓存隔离；Bash 独立非 PTY 草稿（须生产方确认 `argumentsVerbatim === true`，多行/尾换行/切目标均 0 次 PTY 写入）；`zh → en → zh` 同页切换零丢态、Preview `marks=on/off`。 | `adapters.test.tsx`、`extractChanges.test.ts`、`sessionDiff.test.ts`、`ShellView` & `agentTestRuns` 同 ID 双卡回归、用户多块换行与乱序回归、Bash 草稿零 PTY 写入测试。 |
| **Layer 5 · 带宽放大与渲染帧预算** | 沿用第三轮确认基线（`OutputSink` 留头 20 KiB，每 50 ms 送 4 KiB × 256 次 = 1 MiB，结束单次 `flush()`；基线：`245 replace / 11 append / 12.48 MB 纯文本 [11.91×]`）：对比改造版**常规 `replace` 次数（目标 `<= 52`）、结束屏障次数、总编码字节与末次编号 `255`**（另设每块强制刷新顺序测试）；验证 Mode 2 替换转 Mode 1 `append` 精准衔接已发送基线；512 KiB 单调流保持 O(delta) `append` 不冻结；`npm run perf:streaming` 24 项通过 + 工具卡展开非跟底锚定漂移 `<= 2 px` + `emitResidents` 零额外广播。 | Bash 50 ms 模拟时钟压测（对照 11.91× 基线）、单调流压测、`scripts/streaming-perf-gate.mjs`。 |

- 同步升级 [`nativeToolGallery.ts`](../../../apps/renderer/src/preview/nativeToolGallery.ts) 为 OMP v19.5.0 真实契约夹具，彻底清除早期虚构字段。

### 8.1 同一会话写盘、关闭与重开（Layer 1 / 2）

**分别验证写入与读取。** 第五轮的 5 组事件顺序覆盖不同调用 ID、同 ID 并发按 A 或 B 先结束、同 ID 串行且 B 在占位前有或没有进度。核对每份原生结算记录只写一次，并保留早到终态与切换会话隔离测试。第六轮另加下表 5 组磁盘对照。

使用合成工具事件与真实 `AgentSession`，先保存 A 并关闭会话。双调用用例通过 [`SessionManager.open`](https://github.com/can1357/oh-my-pi/blob/a5f826f1852f60006122faf97da8a784dee50396/packages/coding-agent/src/session/session-manager.ts) 重开同一文件，使用新的作业管理器追加 B，再关闭并重开。移除实时候选与投影缓存，先核对文件中的 `job_result`，再让 Runtime 历史和 Host 冷归档**分别**对照每条原消息的预期值。下表的 A、B 分别代表 `done A`、`done B`。

| 输入条件 | 基线原生记录 | 基线 Runtime 历史 | 基线 Host 冷归档 | 新记录验收 |
| --- | --- | --- | --- | --- |
| 作业 ID 相同，调用 ID 不同 | A、B | A、B | A、B | 各归原消息 |
| 调用 ID 相同，作业 ID 不同 | A、B | A、B | A、B | 各归原消息 |
| 消息 ID 不同，调用与作业 ID 均复用 | A、B | B、B | B、B | 两端均为 A、B |
| 单调用，ID 长 256 个 ASCII 字符 | A | A | A | 两端均为 A |
| 单调用，ID 长 257 个 ASCII 字符 | A | `started A / unknown` | `started A / running` | 两端均为 A |

`e4d9cf27` 的 5 组原生记录全部正确，重建 3 组通过、2 组失败。另测兄弟分支复用两个 ID、明确归属的跨分支迟到终态、旧记录无归属且多候选。前两者按所属消息归并，最后一种按 §5.1.1 降级，不得将同一结果套用到两张卡。

### 8.2 延迟读取、参数证明与卡片交互（Layer 3 / 4）

| 用例 | 动作与期望 |
| --- | --- |
| 新延迟字段的确认 | A 已落盘，B 复用调用 ID 且只有调用消息落盘。B 发出 820,000 B 公开正文。分别在确认前、旧回调返回后、B 真正落盘后用 B 的引用和 `relocate` 读取，均应得到 B。仅最后一次可以确认持久化。覆盖内存与临时文件两种存储、同一位置替换版本、换代及迟到回调。 |
| 旧占位的撤销 | 820,004 B 旧占位被短正文、显式空串或不可读终态取代。旧引用不再读出旧值，重定位与已开窗口遵循新终态及其读取权限。仅状态终态保留同作业最后公开输出。 |
| 参数原样证明 | 对照普通参数、主目录缩写与字面 `~/`、上游替换的合成标记、旧 JSONL 缺证、嵌套调用及分片换源。检查首帧、预览、完整回读和缓存命中。仅有当前有效证明的完整值可启用预填。不得出现私有参数副本，所有用例确认前 PTY 写入均为 0。 |
| 同 ID 双卡 | 两条相邻助手消息合并成一个视觉回复后，测试面板仍有 A、B 两行。依次点击、关闭、重开，核对定位、展开、高亮和 Shell 轨迹。切换 B 的折叠状态不影响 A，无重复 React key。仅 A 挂载时定位 B 应等待 B 挂载。B 不存在时返回未找到，不点击 A。 |

---

## 9. 详细文件级增 / 改 / 删清单

> 所有路径均基于 [仓库根目录](../../..)。

### 9.1 新增文件（ADD）

| 包 / 模块 | 文件路径 | 核心职责与导出 |
| --- | --- | --- |
| `studio-protocol` | `packages/studio-protocol/src/contracts/transcript-projection.ts` | **共享权威投影核（整文件镜像，零 `throw`、零 `node:*`）**：`CONVERSATION_REDACT_KEY_PATTERN`、`CONVERSATION_USAGE_TOKEN_KEYS`、`isNumericUsageValue`、`conversationRedactKey`、`shortenHomePath`、`isComputerContinueMessage`、`publicConversationRole`、`isExecutionMessageRole`、`isHarnessInjectedUserMessage`、`projectUserMessageBlocks`、`unavailableBinaryImageBlock`、`isReplyWriteCall`、`projectAdvisorContent`、`normalizePendingAsyncJob`、`probeRasterDimensions`、`projectToolMediaCore`、`sanitizeMcpPublicProjection`（含多段拆分与嵌套 `toolCommands[].inner`）、`extractBoundedChangesSummary`、`publicRichText`、`scanWireReferenceTokens`、`projectArchiveBodyAtoms`。 |
| `studio-protocol` | `packages/studio-protocol/test/transcript-projection.test.ts` | 共享投影核纯函数单测（含用户多块顺序、MCP 直接/嵌套多段净化、值类型守卫白名单、压帧前 `changesSummary`、悬空 `async` 在线/离线区分、PNG/JPEG/GIF/WebP 尺寸与预算）。 |
| `studio-host` | `packages/studio-host/test/transcript-projection-parity.test.ts` | Layer 1/3 终态事实与帧预算压测，含 §8.1 磁盘样本的独立冷归档期望（800 KiB 正文 + 250 KiB `data` + PNG 防挤出、50 条帧引用逐条预算、无状态 `limit=1` vs `limit=50` `relocate`、MCP 直接/嵌套多副本零泄露、冷归档平权、`sanitizations` vs `omissions` 边界）。 |
| `overlay` | `omp-patch/overlay/packages/coding-agent/test/studio-job-result-rebuild.test.ts` | 用真实 `AgentSession`、`SessionManager` 验证 §8.1 的写入与重开顺序、切换会话及分支隔离。与 Host 测试共用合成样本约定，分别断言原生记录和公开结果。 |
| `renderer` | `apps/renderer/src/content/blocks/blockHydrationController.ts` | 从 `TruncatedBlockBar.tsx` 抽离的共享缓存订阅与水合状态机（**完整保留 `[access.key, target.location, version]` 键控**，换代/换分支/无版本旧端均取消旧请求）。 |
| `renderer` | `apps/renderer/src/conversation/tools/envelope.ts` | `NormalizedToolEnvelope`、`NormalizedOutputMeta`（全字段）、`HydratedToolOverlay`、`resolveToolTextOutput()`（生命周期感知）、`normalizeToolEnvelope()`（`WeakMap` 基础缓存 + 按稳定身份保图合并）、`parseOutputMeta()`、`extractErrorSummary()`、`extractXdevEnvelope()`。 |
| `renderer` | `apps/renderer/src/conversation/tools/extractChanges.ts` | **纯非 React 落盘变更提取器**（零 React 依赖）：统一处理 `edit`/`write`/`ast_edit`（排除 `applied: false` 预览与失败文件、空 `perFileResults: []` 零伪回退）与 `resolve`（含嵌套 `sourceResultDetails` 去重）。 |
| `renderer` | `apps/renderer/src/conversation/tools/registry.ts` | `ToolAdapter` 接口、`resolveToolKind()`（新增 `cfg://`、`reject`）、注册表查找与协议子路由。 |
| `renderer` | `apps/renderer/src/conversation/tools/useHydratedTool.ts` | 固定三槽位（`arguments` / `output` / `data`）工具水合钩子：复用 `blockHydrationController`，`<= 256 KiB` 原地还原、`> 256 KiB` 转 `TranscriptDocument`，严禁自动预拉与动态 Hook 循环。 |
| `renderer` | `apps/renderer/src/conversation/tools/primitives.tsx` | 共享视觉原语：`ToolCardFrame`（轻容器 + 30–32px 顶栏 + 局部脱敏徽标 + 错误摘要条 + 280–320px 舒适限高与渐隐）、`ScrollPane`、`Kv`（全中文键）、`CodeLines`（跳段行号）、`DiffRowsView`（行内字符级 Diff）、`ToolFileRow`、`OmittedRows`、`ToolOutputMetaFooter`（区分五类截断语义 + `OmpResourceChip` + 折叠 LSP 诊断）、`ToolMedia`（移除 8 图静默裁切）、`FallbackToolBody`。 |
| `renderer` | `apps/renderer/src/conversation/tools/toolCards.css` | 新一代工具卡样式表（对齐 `content.css`，遵守 `tokens.css` 与 `check-renderer-motion.mjs`）。 |
| `renderer` | `apps/renderer/src/conversation/tools/inlineDiff.ts` | 有界行内字符级/词级 Diff 算法（带输入级有界 LRU 缓存，单帧 `< 1 ms`）。 |
| `renderer` | `apps/renderer/src/conversation/tools/searchSnippet.ts` | 条件搜索命中居中上下文裁切（仅在有可靠命中区间时裁切，O(1) 零回溯）。 |
| `renderer` | `apps/renderer/src/conversation/tools/LiveElapsed.tsx` | 独立 `1s` 实时耗时叶子组件（读取 `tool.startedAt`，`tabular-nums`，父卡 0 重渲染）。 |
| `renderer` | `apps/renderer/src/conversation/tools/adapters/{filesystem,edit,search,shell,agents,forge,mcp,memory,planningAndGoal,automationAndMedia,metaAndMisc}.tsx` | **11 个高内聚领域适配器**，全量对齐 OMP v19.5.0 43 项工具契约与全部安全/视觉规格。 |
| `renderer` | `apps/renderer/src/conversation/{filePathMeta,turnChanges,subagentMeta,todoState,planExtraction,toolMedia,askMeta}.ts` | 从 `toolMeta.ts` 拆出的 6 域纯非 React 模块，解耦 32 个跨目录消费方。 |
| `renderer` | `apps/renderer/src/conversation/tools/__tests__/{adapters.test.tsx,extractChanges.test.ts}` | 11 个领域适配器的多态回归（Live / 后台占位 / History）、`useHydratedTool` 固定槽位/版本失效/保图、`extractChanges`（含 `ast_edit`/`resolve` 三项回归）、`inlineDiff`/`searchSnippet`/`LiveElapsed` 与兄弟 `ToolView` 稳定性单测。 |

### 9.2 修改文件（MODIFY）

| 包 / 模块 | 文件路径 | 具体改动点 |
| --- | --- | --- |
| `studio-protocol` | [`packages/studio-protocol/src/contracts/conversation.ts`](../../../packages/studio-protocol/src/contracts/conversation.ts) & [`runtime-views.ts`](../../../packages/studio-protocol/src/contracts/runtime-views.ts) | ① 从 `transcript-projection.ts` 重导出值类型守卫 `conversationRedactKey` 及常量；② 块级新增 `sanitizations`（`ContentOmission` 保持严格三态与 `ref?: never`）及压帧前来源/公开范围标记；③ 三类工具事件均携带调用归属，`tool.updated` 增补 `outputGap` 与 `workTapeCleared`。④ `tool.started`、历史 `toolCall` 与 `readBlock` 参数回读结果按 §5.4.1 传递可选 `argumentsVerbatim`；⑤ `runtime-views.ts:137` 的 `shell.view.read/release` 补齐所属消息定位。 |
| `studio-protocol` | [`packages/studio-protocol/src/contracts/transcript-budget.ts`](../../../packages/studio-protocol/src/contracts/transcript-budget.ts) | ① `toolShell()` / `fitTranscriptFrame()` 固定保留媒体计数 + 逐条预算装入 `computerFrames` 引用、保护最小 `{ async: { state, jobId } }`、来源/公开范围标记与有界 `changesSummary`；② **`compactBlock()` 压帧替换参数为预览时必须显式撤回 `argumentsVerbatim`**（仅未裁剪原样值及完整恢复版本保留）；③ 先分离媒体像素再按同一公开字段计费 `512 B` 门槛，共享纯函数 `isPublicFieldReadable()`。 |
| `studio-protocol` | [`packages/studio-protocol/src/index.ts`](../../../packages/studio-protocol/src/index.ts) | 导出 `./contracts/transcript-projection.js`。 |
| `scripts` | [`scripts/sync-studio-protocol.mjs`](../../../scripts/sync-studio-protocol.mjs) | 将 `transcript-projection.ts` 纳入与 `transcript-budget.ts` 同级的**整文件函数与变量镜像**（确保 `isNumericUsageValue` 等私有辅助函数 100% 自动保留），执行 `npm run protocol:sync`。 |
| `overlay` | [`omp-patch/overlay/packages/coding-agent/src/studio/conversation-protocol.ts`](../../../omp-patch/overlay/packages/coding-agent/src/studio/conversation-protocol.ts) & [`runtime-views-protocol.ts`](../../../omp-patch/overlay/packages/coding-agent/src/studio/runtime-views-protocol.ts) | ① 删除手工脱敏副本，改为重导出 `./generated/contracts/transcript-projection`；② 在 `L130` 与 `L156` 同步声明 `argumentsVerbatim`、`outputGap`、`workTapeCleared` 及 `tool.completed` 调用归属字段；③ 在 `runtime-views-protocol.ts:119` 同步 `shell.view.read/release` 调用定位。 |
| `seam` | [`agent-session.ts`](https://github.com/can1357/oh-my-pi/blob/a5f826f1852f60006122faf97da8a784dee50396/packages/coding-agent/src/session/agent-session.ts)、[`session/transcript/tool-execution.ts`](https://github.com/can1357/oh-my-pi/blob/a5f826f1852f60006122faf97da8a784dee50396/packages/coding-agent/src/session/transcript/tool-execution.ts) | 登记、消费与写入阶段关联所属调用，`job_result` 的读写保留稳定归属并兼容旧记录。早到终态不得误配给下一次调用。 |
| `seam` | [`sdk.ts`](https://github.com/can1357/oh-my-pi/blob/a5f826f1852f60006122faf97da8a784dee50396/packages/coding-agent/src/sdk.ts)、[`extensions/wrapper.ts`](https://github.com/can1357/oh-my-pi/blob/a5f826f1852f60006122faf97da8a784dee50396/packages/coding-agent/src/extensibility/extensions/wrapper.ts)、[`agent-loop.ts`](https://github.com/can1357/oh-my-pi/blob/a5f826f1852f60006122faf97da8a784dee50396/packages/agent/src/agent-loop.ts) | 在能确认最终执行参数的边界产生 §5.4.1 的证明，覆盖顶层和嵌套。按实际改动选最小接缝，未纳入分组的上游文件先登记到 [`omp-seam.mjs`](../../../scripts/omp-seam.mjs)，通过 regen 生成补丁。 |
| `overlay` | [`deferred-projection-store.ts`](../../../omp-patch/overlay/packages/coding-agent/src/studio/services/deferred-projection-store.ts)、[`host/runtime-services.ts`](../../../omp-patch/overlay/packages/coding-agent/src/studio/host/runtime-services.ts) | 按 §5.1.3 限定确认回调作用范围。核对所属调用、持久化字段及版本，仅确认同一槽位实例。终态撤销待确认旧占位，保留未落盘的新值。 |
| `overlay` | [`conversation-projector-hub.ts`](../../../omp-patch/overlay/packages/coding-agent/src/studio/services/conversation-projector-hub.ts)、[`host/runtime-services.ts`](../../../omp-patch/overlay/packages/coding-agent/src/studio/host/runtime-services.ts)、[`runtime-view-service.ts`](../../../omp-patch/overlay/packages/coding-agent/src/studio/services/runtime-view-service.ts) | 主/子会话支持多候选查询。Shell 读取、缓存、释放、等待状态与历史轨迹均使用所属调用身份。 |
| `overlay` | [`omp-patch/overlay/packages/coding-agent/src/studio/services/conversation-visibility.ts`](https://github.com/the-snowpear/omp-studio/blob/e4d9cf27eb9600a0bfb328244d21ffce0bb0489a/omp-patch/overlay/packages/coding-agent/src/studio/services/conversation-visibility.ts) | 委托 `./generated/contracts/transcript-projection`。 |
| `overlay` | [`omp-patch/overlay/packages/coding-agent/src/studio/services/conversation-media.ts`](../../../omp-patch/overlay/packages/coding-agent/src/studio/services/conversation-media.ts) | 委托 `projectToolMediaCore()` 与 `sanitizeMcpPublicProjection()`，注入 `parseImageMetadata`；单张省略写入 `sanitizations.data.mediaStripped` 而非封死整块。 |
| `overlay` | [`omp-patch/overlay/packages/coding-agent/src/studio/services/conversation-sanitizer.ts`](../../../omp-patch/overlay/packages/coding-agent/src/studio/services/conversation-sanitizer.ts) | ① `publicJsonProjection()` 传 `(key, value)` 给 `conversationRedactKey` 并产出独立 `sanitizations`（不再将局部脱敏标成整块 `redacted`）；② `shrinkToBudget()` 多轮比例缩减并保留核心骨架键与 `truncated` 标志；③ `shortenHomePath` 委托共享投影核。发生路径改写或净化时撤回原样证明。 |
| `overlay` | [`omp-patch/overlay/packages/coding-agent/src/studio/services/conversation-live-projector.ts`](../../../omp-patch/overlay/packages/coding-agent/src/studio/services/conversation-live-projector.ts) | ① 用户消息改调 `projectUserMessageBlocks()` 对齐三路 `blockIndex`；② 实施 Mode 1（按已发送基线单调 `append`）/ Mode 2（节流有界 `replace` + 结束屏障）分治，排除 `presentation: "reply"` 进尾窗，按所属调用传递输出缺口和有效的参数原样证明，捕获异步确认对应的槽位实例；③ `L976` 待发合并与 `L1606` 超帧拆分实施**先计信封与元数据字节再分文本**（含 `workTapeCleared` 显式域清除与超限元数据有界裁剪）。 |
| `overlay` | [`session-transcript-service.ts`](../../../omp-patch/overlay/packages/coding-agent/src/studio/services/session-transcript-service.ts) | 按 §5.1.1 关联原生记录后生成公开 ID，按匹配的活作业调用 `normalizePendingAsyncJob`。接入 MCP 公开投影、压帧前 `changesSummary` 与用户多块对齐。`readBlock()` 与 `locatePublicField()` 共享 `isPublicFieldReadable()`。 |
| `studio-host` | [`packages/studio-host/src/session-archive-reader.ts`](../../../packages/studio-host/src/session-archive-reader.ts) | 按 §5.1.1 使用原始 ID 匹配作业和所属消息。全量及增量重建使用相同规则。接入 `transcript-projection.ts`，恢复工具图片/`computerFrame`、`richText`/`atomReferences`、MCP 直接与嵌套单一公开投影、压帧前 `changesSummary`、用户多块下标对齐、离线悬空 `async.running → unknown` 与无状态 `isPublicFieldReadable()`。 |
| `studio-host` | [`packages/studio-host/src/conversation-coalescer.ts`](../../../packages/studio-host/src/conversation-coalescer.ts) | 仅合并同一所属调用及作业的更新，按「域缺席保留 / 域到达整组替换 / `workTapeCleared` 清空」合流并保留 `workTape`/`images`/`askPreview`/`replies`/`progress`（完整保留既有 UTF-8 与跨事件代理对边界保护）。 |
| `studio-host` | [`packages/studio-host/src/replay-text-buffer.ts`](../../../packages/studio-host/src/replay-text-buffer.ts) & [`conversation-events.ts`](../../../packages/studio-host/src/conversation-events.ts) | `ReplayTextBuffer` 升级为 O(1) 均摊 256 KiB 尾窗滑块并透传 `truncated` 与 `outputGap`；**在 Host 分离前台轮次生命周期与旧轮后台任务回放状态（迟到旧轮更新绝不清空前台新轮，缺前缀显式报不完整）**；在两种回放路径对 `presentation === "reply"` 保留开头；对齐 `workTapeCleared` 与合并后单事件预算计费。 |
| `renderer` | [`apps/renderer/src/conversation/conversationViewModel.ts`](../../../apps/renderer/src/conversation/conversationViewModel.ts) | ① `ToolView` 保留所属消息 `itemId`。`LiveOutput`/`LiveTool`/`ToolView` 透传 `workTape`、`startedAt` 与 `outputGap`；② **按 `(call, result, liveTool, turnOpen)` 元组稳定化每个 `ToolView` 引用（随测试一并在 Phase A 落地）**；③ **用户 `TimelineRow` 保留不可变原始块序列（或含非文本占位的索引区间表），供多块按 `blockIndex` 展开与复制共同消费**。 |
| `renderer` | [`apps/renderer/src/conversation/conversationStore.ts`](../../../apps/renderer/src/conversation/conversationStore.ts) | ① `conversation.tool.started` 保存 `startedAt`；② `conversation.tool.updated` 对 `presentation === "reply"` 分流保留开头、其余走 64 KiB 尾窗并维护 `outputGap` 重置/累积/去重，按 `workTapeCleared` 合并 `workTape`；③ `conversation.tool.completed` 按所属消息、调用和作业归并，业务终态折入后清除 `liveTool`，后台占位保持活跃（不触碰 `clientSubmissionId` 主干）。 |
| `renderer` | [`apps/renderer/src/conversation/BatchChain.tsx`](../../../apps/renderer/src/conversation/BatchChain.tsx)、[`ConvoTranscript.tsx`](../../../apps/renderer/src/conversation/ConvoTranscript.tsx) & [`ConversationItemView.tsx`](../../../apps/renderer/src/conversation/ConversationItemView.tsx) | `BatchChain` 补折叠摘要箭头与异常角标、运行态子阶段 + `<LiveElapsed />`、`ThinkCard` 轻量操作条并迁移直读 `tool.output`（完整保留 `.tl-row.is-error` 全行红）；`ConvoTranscript.tsx:203` 迁移使用 `planExtraction.ts`；`ConversationItemView.tsx:863` 改为按 `blockIndex` 原位合并多块用户消息恢复值再渲染与复制。 |
| `renderer` | [`apps/renderer/src/conversation/ToolBody.tsx`](../../../apps/renderer/src/conversation/ToolBody.tsx) & [`toolMeta.ts`](https://github.com/the-snowpear/omp-studio/blob/e4d9cf27eb9600a0bfb328244d21ffce0bb0489a/apps/renderer/src/conversation/toolMeta.ts) | `ToolBody.tsx` 瘦身为 ~100 行门面；`toolMeta.ts` 瘦身为纯兼容 re-export 门面（彻底废弃旧 `toolFields()`）。 |
| `renderer` | [`apps/renderer/src/conversation/sessionDiff.ts`](../../../apps/renderer/src/conversation/sessionDiff.ts)、[`agentTestRuns.ts`](../../../apps/renderer/src/conversation/agentTestRuns.ts)、[`AgentTestsPane.tsx`](../../../apps/renderer/src/conversation/AgentTestsPane.tsx) & [`ShellView.tsx`](../../../apps/renderer/src/conversation/ShellView.tsx) | `sessionDiff.ts` 改用纯非 React `tools/extractChanges.ts`；`agentTestRuns.ts:68` 与 `AgentTestsPane.tsx:47` 改用 `(itemId, toolCallId)` 去重与列表键；`ShellView.tsx:30` 透传所属消息定位（旧端无法唯一定位时显式提示回放不可用）。 |
| `renderer` | [`WorkbenchCanvas.tsx`](../../../apps/renderer/src/workbench/WorkbenchCanvas.tsx)、[`conversationReveal.ts`](../../../apps/renderer/src/conversation/conversationReveal.ts)、[`ConvoTranscript.tsx`](../../../apps/renderer/src/conversation/ConvoTranscript.tsx)、[`ConversationItemView.tsx`](../../../apps/renderer/src/conversation/ConversationItemView.tsx)、[`BatchChain.tsx`](../../../apps/renderer/src/conversation/BatchChain.tsx) | §7.2 的组合身份从测试行传到卡片，贯穿虚拟挂载、DOM 定位、展开和高亮。保留合并回复及原有视觉布局。 |
| `renderer` | [`apps/renderer/src/content/policy.ts`](../../../apps/renderer/src/content/policy.ts)、[`TranscriptContent.tsx`](../../../apps/renderer/src/content/TranscriptContent.tsx)、[`TranscriptDocument.tsx`](../../../apps/renderer/src/content/blocks/TranscriptDocument.tsx) & [`TruncatedBlockBar.tsx`](../../../apps/renderer/src/content/blocks/TruncatedBlockBar.tsx) | `policy.ts` 新增受限 `mcp-content` 预设（`files: false, terminal: false, resources: "none"`）；`TranscriptDocument` 支持 `openInline()` 本地只读浮窗；`TruncatedBlockBar` 接入共享 `blockHydrationController`（保留 `[access.key, location, version]` 键）并渲染 `sanitizations` 轻量徽标。 |
| `renderer` | [`blockReader.ts`](../../../apps/renderer/src/content/blockReader.ts)、[`useBlockRead.ts`](../../../apps/renderer/src/content/useBlockRead.ts)、[`expandedBlocksCache.ts`](../../../apps/renderer/src/content/expandedBlocksCache.ts) | 逐片确认当前来源的投影保证。参数证明随调用、版本和来源失效，单独的缓存文本不能授予操作资格。 |
| `renderer` | [`apps/renderer/src/styles/tokens.css`](../../../apps/renderer/src/styles/tokens.css) & [`workbench.css`](../../../apps/renderer/src/styles/workbench.css) | `tokens.css` 增补 `--diff-add-inline` / `--diff-del-inline`；`workbench.css` 清理让位给 `toolCards.css` 的旧死锁限高与 `.md-code-pre` 剥框规则（保留 `.tl-row.is-error` 全行红与轮次竖线）。 |
| `renderer` | [`apps/renderer/src/preview/nativeToolGallery.ts`](../../../apps/renderer/src/preview/nativeToolGallery.ts) | 升级为 OMP v19.5.0 真实契约夹具，覆盖失败卡、LSP 诊断、字符级 Diff、`ast_edit` 预览、MCP 多模态与长日志省略样例。 |
| `renderer` | [`apps/renderer/src/i18n/locales/zh.ts`](../../../apps/renderer/src/i18n/locales/zh.ts) & [`en.ts`](../../../apps/renderer/src/i18n/locales/en.ts) | 成对补齐全部 30 处旧裸英文 `<Kv>` 标签、五类截断文案、顶栏操作、折叠摘要角标、局部脱敏提示、展开剩余项及 `cfg://`/`reject` 词条。 |
| `docs / scripts` | [`doc/feature-index.md`](../../../doc/feature-index.md)、[`doc/streaming-visual-spec.md`](../../../doc/streaming-visual-spec.md)、[`scripts/streaming-perf-gate.mjs`](../../../scripts/streaming-perf-gate.mjs)、[`scripts/core-suites.mjs`](../../../scripts/core-suites.mjs) | 同步功能索引、视觉规格书、展开锚定门禁与核心测试名单。 |

### 9.3 明确保留兼容的文件

- 保留 [`SpillLink.tsx`](https://github.com/the-snowpear/omp-studio/blob/e4d9cf27eb9600a0bfb328244d21ffce0bb0489a/apps/renderer/src/conversation/SpillLink.tsx) 对旧调用方的导出兼容，新工具层内部资源统一使用 `OmpResourceChip`；
- 保留 [`ShellView.tsx`](../../../apps/renderer/src/conversation/ShellView.tsx)、[`WorkTapeDetailsView.tsx`](../../../apps/renderer/src/conversation/WorkTapeDetailsView.tsx)、[`ActionsSteps.tsx`](../../../apps/renderer/src/conversation/ActionsSteps.tsx)、[`textChunks.tsx`](../../../apps/renderer/src/conversation/textChunks.tsx)、[`CommandBlock.tsx`](../../../apps/renderer/src/conversation/CommandBlock.tsx) 的既有展示与交互。Shell 归属和内容读取按 §9.2 调整；
- 保留 [`ToolBody.test.tsx`](../../../apps/renderer/src/conversation/ToolBody.test.tsx) 中面向真实用户行为的断言，迁移旧虚构夹具断言至 `tools/__tests__/adapters.test.tsx`。

---

## 10. 重排后的四阶段实施路线、既有测试迁移与验收门禁

### 10.1 实施顺序重排（先止血 → 双链路垂直验证定契约 → 全量模块化与视觉升级 → 独立增强）

吸取评审关于“若先重写全部 43 张工具卡、再动底层投影/预算契约存在高返工风险”的建议，v1.2.5 将实施路线重排为 **Phase A → Phase B → Phase C → Phase D**：

> **命令执行说明**：本机存在 `.tools/build-cache/run.cjs` 时优先前缀 `node .tools/build-cache/run.cjs`；[`scripts/check.mjs:230-265`](../../../scripts/check.mjs) 规定 `--suite` 只能配合**单个** `--only <unit>` 使用，且 `--only renderer` 不会自动触发 `arch`/`selects`/`motion`，下方已全部拆为可直接执行的合法命令。

| 阶段 | 建议工期 | 核心交付范围 | 合法可执行验证命令 | 回退边界 |
| --- | --- | --- | --- | --- |
| **Phase A · P0 非 MCP 用户可见缺陷极速止血（零协议/Overlay，可立即开工）** | 1–2 人日 | 立刻修复最高频可感知 Bug 且严守 MCP 与 Plan 边界：<br/>1. 抽离生命周期感知 `resolveToolTextOutput()`，修复**确定为非 MCP 普通工具**的 `toolFields()` 及直读点（`ReadBody:514`、`GrepBody:937`、`GlobBody`、`BatchChain:295` `Think`、`askAnswer`），同时修复历史丢正文与后台占位 `"started"` 倒挂；**占位仅供显示、绝不参与 `append` 前缀拼接（含旧端首个 `append` 防 `startedprogress` 回归）**；旧端包装工具详情不完整/无法判定时保持安全摘要（绝不自动拉取详情判别），MCP 新正文/展开/复制留给 Phase B 原子合流；`ConvoTranscript.tsx:203` 计划提取保持 `details.planContent` 与计划文件优先（过 `PlanSaveAndQuit` 回归）；<br/>2. 修非 `xdev` `ResolveBody` 认 `"apply"`、`WriteBody` 认 `madeExecutable`、`collectAgents` 从 `aborted`/`error`/`exitCode` 推导状态、`BashBody` 展示 `bashDisplay.truncated`；<br/>3. `ConversationStore` + `conversationViewModel` 补接实时 `workTape` 与 `startedAt`：区分「停止运行态显示」与「删除 `liveTools` 记录」（工具先完成、消息后持久化期间保留终态至折入，后台占位持续接收更新），并**将最小兄弟 `ToolView` 引用稳定化随回归测试一并落地**。 | `npm run check -- --fast`<br/>`npm run check -- --only renderer --suite ToolBody --suite BatchChain --suite conversationStore --suite conversationViewModel.tool-lifecycle --suite PlanSaveAndQuit` | 仅限 Renderer 单包，随时单提交回退。 |
| **Phase B · Bash + MCP 双链路原型实测与协议冻结（闭合全部冻结条件后再冻结 `studio.26`）** | 4–5 人日 | **围绕冻结条件开展双链路原型实测，全部通过后再冻结 `studio.26`**：<br/>1. **Bash、上游作业持久化与跨轮回放垂直链**：评估并落地 `agent-session.ts:5202` 按所属调用登记、消费并持久化 `job_result` 的接缝（§8.1 两组各 5 例、跨会话与分支隔离、原生 ID 关联后再缩写）、主/子会话在线活作业多候选、`tool.completed`/`shell.view.read/release` 归属定位、Mode 1/Mode 2 分治（50 ms 模拟时钟对照 11.91× 基线，常规 `replace <= 52`）、Host 分离前台轮次与旧轮后台回放、占位不污染增量且无文本元数据不建输出基线、终态单调不倒退、仅状态保底 + 显式空串 `""`、`DeferredProjectionStore` 撤销旧占位并按所属字段、版本和槽位实例确认新结果、Runtime/Host/Renderer 全链路 `presentation: "reply"` 留头、超帧与 Host 合并预算、`workTapeCleared`（含纯清除路径）、`ConversationCoalescer` 保元数据与 UTF-8 代理对、§5.4.1 执行边界确认 `argumentsVerbatim`、预览撤回与 `readBlock` 完整回读；<br/>2. **MCP + 共享投影/统一计费垂直链**：整文件镜像 `contracts/transcript-projection.ts`（含 `isNumericUsageValue` 与值类型守卫白名单，同步补齐 Overlay `conversation-protocol.ts:130,156`）、`sanitizeMcpPublicProjection()`（覆盖 `{ result: [...] }`、嵌套 `toolCommands[].inner`、压帧前来源标记与 LSP `serverName` 反例、上游预裁剪与公开附件守卫、逐片按当次来源校验同版换源、首版纯文本或受限 `preset="mcp-content"` 禁用正文自动 `<img>`）、先分离媒体再计费 `512 B` 门槛的 `isPublicFieldReadable()`、逐条预算 `mediaSummary`、`toolShell()` 保护最小 `{ async: { state, jobId } }` 与按来源前置去重的有界 `changesSummary`、用户多块下标对齐与本机冷归档平权；<br/>3. 更新 §10.3 既有单测并跑通新旧 Runtime 兼容测试。 | `npm run protocol:sync:check`<br/>`npm run test:tooling`<br/>`npm run omp:patches:regen`（协议冻结时递增至 **`studio.26`** 并确认 vendor 干净）<br/>`npm run omp:verify:patches`<br/>`npm run check -- --only arch`<br/>`npm run check -- --only studio-protocol --suite transcript-projection --suite transcript-budget --suite conversation.test`<br/>`npm run check -- --only studio-host --suite session-archive-reader --suite conversation-coalescer --suite replay-text-buffer --suite conversation-events-replay --suite transcript-projection-parity`<br/>`npm run check -- --production` | 原型阶段不阻塞 Phase A，全部冻结条件实测通过再冻结 `studio.26`；向后兼容旧 Runtime/旧 SSH。 |
| **Phase C · 全量模块化、43 工具对齐与锁定视觉体验升级（零 Overlay）** | 5–7 人日 | 基于 Phase B 已冻结契约全面铺开前端重构与已锁定视觉升级：<br/>1. 沿用 Phase A 的兄弟 `ToolView` 稳定引用，按 §7.2 统一测试列表、虚拟定位、卡片键与折叠状态；落地 `conversation/tools/`（`NormalizedToolEnvelope` + 完整 `OutputMeta`/`outputIncomplete` 五类文案 + 纯非 React `extractChanges.ts` 消费完整结果或 `changesSummary` + 11 个高内聚领域适配器 + 43 项工具全对齐）；<br/>2. 落地共享 `blockHydrationController`（保留 `[access.key, location, version]` 完整键）+ 固定三槽位 `useHydratedTool` + `ConversationItemView` 多块按 `blockIndex` 原位合并 + `TranscriptDocument.openInline()` 本地浮窗；<br/>3. 落地全部已锁定视觉与交互规格：`ToolCardFrame` 轻容器/统一顶栏/错误摘要条/280–320px 舒适限高与底缘渐隐、`toolCards.css`、`BatchChain` 折叠箭头与异常角标 + 运行态子阶段 + `<LiveElapsed />`、`ThinkCard` 安静左竖线 + 顶部轻操作条、完整保留 `.tl-row.is-error` 全行红、Bash 吸顶命令与**独立非 PTY 可编辑终端草稿**（无有效证明时仅允许查看和复制公开内容）、Edit 行内字符级 Diff + 失败分栏 + LSP 页脚、Grep/Find 条件居中上下文 + 显式分页、MCP `[server]` 徽章 + `preset="mcp-content"` + Forge `preset="forge-content"`、全量 30 处中文 `<Kv>` 词条；<br/>4. 拆解 `toolMeta.ts` 为 6 域纯模块保留薄门面，升级 `nativeToolGallery.ts` 至 v19.5.0。 | `npm run check -- --only arch --only selects --only motion`<br/>`npm run check -- --only renderer`<br/>`npm run check -- --only renderer --suite ToolBody --suite BatchChain --suite conversationReveal --suite ShellView --suite blockReader --suite TranscriptContent --suite streamingFrameCost --suite adapters --suite extractChanges --suite sessionDiff --suite i18n`<br/>`npm run perf:streaming`<br/>`npm run check -- --production` | 保留 `ToolBody.tsx` 与 `toolMeta.ts` 薄门面，外层 `ConvoTranscript` 与 32 个消费方零破坏。 |
| **Phase D · 独立可选增强（如改动 Overlay 须完整走 `studio.27` 补丁流程）** | 2–3 人日 | 1. **受控 Bash 一键重跑**：仅当同时满足 ① 命令来自满足 §5.4.1 的完整原样 `call.arguments`（`argsComplete === true`）；② 业务终态且未被策略拒绝/重定向；③ 目标、工作区与原 `cwd` 核验通过；④ 历史/跨会话/子代理调用经显式确认弹窗展示目标 + `cwd` + 完整命令后才允许执行；<br/>2. **受控流式 `argsPreview`**：复用上游 `decodeStreamedToolArgs()` 增补独立字段，按所属消息与调用定位预览、取消/异常清理、到达 `toolcall_end`/`tool_execution_start` 的合并清除过渡，不混入 `output`、不推进 `structureToken`、不计入 Changes/重跑、节流 `>= 150 ms` 且 `<= 32 KiB`、不触发 `residents.changed`；<br/>3. MCP 音频受控预览与扩展交互。 | 如修改 Overlay，必跑：`npm run protocol:sync:check`、`npm run test:tooling`、`npm run omp:patches:regen`（递增至 **`studio.27`**）、`npm run omp:verify:patches`；再跑 `npm run check -- --only arch`、`npm run check -- --only renderer`、`npm run perf:streaming` 与安全护栏单测。 | 完全独立于 Phase A–C，可按需开关或延期。 |

### 10.2 新旧 Runtime / 旧 SSH 远端兼容矩阵

| 连接组合 | 行为与降级保障 |
| --- | --- |
| **新 Renderer + 新 Host + 新 Runtime（`studio.26`）** | 完整启用共享投影核、值类型守卫白名单、MCP 直接与嵌套单一公开投影、`preset="mcp-content"`、两类流式分治与 `outputGap`/`workTapeCleared`、逐条预算媒体摘要、压帧前 `changesSummary` 与最小 `async` 保护、无状态 `readBlock` 资格、本机冷归档平权与全部新版视觉体验。 |
| **新 Renderer + 新 Host + 旧 Runtime / 旧 SSH（`<= studio.25`）** | **100% 向后兼容与保守安全降级**：`sanitizations`、`outputGap`、`workTapeCleared`、`argumentsVerbatim` 均为纯可选字段；旧端及旧 JSONL 缺少执行边界证明时，Bash 仅允许查看和复制公开内容，禁止预填与重跑；旧端未确认净化时，MCP（含兜底与全文入口）绝不以缺少 `sanitizations` 推定安全，正文始终走受限 `preset="mcp-content"` 并保守降级；旧端仅发 `truncated: true` 时展示中性截断提示（既不伪造 KiB 也不承诺完成后必能看全文）；本机冷归档使用新版 Host 投影，缺失的调用归属和原样证明按 §5.1.1 与 §5.4.1 降级；SSH/WSL 离线仍遵循侧栏 `v1.2` 点击先重连再读正文。 |
| **新 Renderer + 旧 SSH Host（无新版 Archive 投影）** | 前端 `NormalizedToolEnvelope`、生命周期感知输出选择（受 MCP 安全降级约束）、纯变更提取与全部新版视觉体验照常生效，旧端无法唯一定位调用时不提供 Shell 回放，原样证明缺失时禁用预填与重跑。 |

### 10.3 既有测试显式契约迁移清单（不留双模式死兼容壳）

按 `AGENTS.md` 原则，当底层语义升级时**直接更新既有单测契约，不为旧断言保留无用的双模式死代码**：

| 既有测试文件与坐标 | 原断言语义 | Phase B 显式迁移方向 |
| --- | --- | --- |
| `packages/studio-host/test/replay-text-buffer.test.ts:26` | 断言 `ReplayTextBuffer` 留头截尾 | 迁移为断言非 `reply` 日志走 **256 KiB 尾窗滑块 + 准确 `elidedHeadBytes`**，并补 `presentation === "reply"` 保留开头用例。 |
| `packages/studio-host/test/conversation-events-replay.test.ts:25` | 断言事件回放保留开头片段 | 迁移为断言普通工具回放保留最新尾窗并透传 `truncated: true` 与 `outputGap.elidedHeadBytes`，同时验证 96 KiB `out://` 回复保留开头与 `workTapeCleared` 清除态回放。 |
| `packages/studio-host/test/conversation-coalescer.test.ts:153` | 断言工具更新合流保护 UTF-8 与跨事件代理对边界，且仅合并文本 | **完整保留既有 UTF-8 与跨事件代理对边界断言**，新增纯文本保留元数据与 `workTapeCleared` 显式域清除断言。 |
| [`studio-conversation-live-projector.test.ts:624`](../../../omp-patch/overlay/packages/coding-agent/test/studio-conversation-live-projector.test.ts) | 断言超过 256 KiB 的单调追加流冻结为 1 条 `replace` | 迁移为断言 Mode 1 单调追加流突破 256 KiB 后持续发 `<= 32 KiB` `append`；另补 Mode 2 50 ms 模拟时钟节流 `replace` + 结束屏障用例、超帧 883,337 B 元数据先算预算用例与 `presentation: "reply"` 留头用例。 |
| [`session-archive-reader.test.ts:566`](../../../packages/studio-host/test/session-archive-reader.test.ts)（测 **`data`**）& [`studio-session-transcript-service.test.ts:929`](../../../omp-patch/overlay/packages/coding-agent/test/studio-session-transcript-service.test.ts)（测 **`arguments`**） | 分别断言小脱敏对象的 `data` / `arguments` 写 `omissions[part] = { state: "redacted" }` 且 `readBlock(relocate)` 抛 `/unavailable/` | 分别迁移结构断言为 Host `sanitizations.data = { hasRedactions: true }` 与 Runtime `sanitizations.arguments = { hasRedactions: true }`（无 `omissions`、不置 `truncated: true`）；**完整保留**：① `<= 512 B` 小脱敏对象调用 `readBlock(relocate)` 仍抛 `/unavailable/`；② [`session-archive-reader.test.ts:587`](../../../packages/studio-host/test/session-archive-reader.test.ts) 普通公开短正文与子会话重定位保持可用；③ 整字段禁止 `omissions.state === "redacted"`（`ref?: never`）与大脱敏对象 `readBlock` 绝不泄露原秘密。 |

**新增回归的执行范围**

- Phase B 将 §8.1 的上游顺序、跨会话隔离及真实磁盘重开用例放在 §9.1 的 `studio-job-result-rebuild.test.ts`。[补丁验证脚本](../../../scripts/verify-omp-patches.mjs#L142) 会纳入受管理的 Overlay 测试。上游 [`agent-session-job-results.test.ts`](https://github.com/can1357/oh-my-pi/blob/a5f826f1852f60006122faf97da8a784dee50396/packages/coding-agent/test/agent-session-job-results.test.ts) 的切换会话约束也要在该用例中执行。Host 侧由 [`session-archive-reader.test.ts`](../../../packages/studio-host/test/session-archive-reader.test.ts) 与 `transcript-projection-parity.test.ts` 验证同一组记录的冷读与增量重建。
- 在 [`studio-conversation-live-projector.test.ts`](../../../omp-patch/overlay/packages/coding-agent/test/studio-conversation-live-projector.test.ts) 增加新槽被旧回调误确认的回归。在 [`studio-session-transcript-service.test.ts`](../../../omp-patch/overlay/packages/coding-agent/test/studio-session-transcript-service.test.ts) 将长 ID 用例扩展到结算与回读，并验证上游已转换参数不会获得原样证明。
- Phase C 在 [`conversationReveal.test.tsx`](../../../apps/renderer/src/conversation/conversationReveal.test.tsx)、[`BatchChain.expand.test.tsx`](../../../apps/renderer/src/conversation/BatchChain.expand.test.tsx) 与 [`ShellView.test.tsx`](../../../apps/renderer/src/conversation/ShellView.test.tsx) 覆盖 §8.2 的同 ID 双卡操作，包含相邻助手消息合并及目标卡尚未挂载。

### 10.4 最终联合验收清单

- [ ] **历史重建与调用归属**　§8.1 的 5 组事件顺序和 5 组磁盘重开均通过。核对原生记录、Runtime 历史与 Host 冷归档，覆盖两个 ID 均复用、256/257 字符、主/子会话、跨会话与分支隔离。
- [ ] **实时状态与延迟确认**　跨轮回放隔离，占位不拼接首段正文，早到终态不倒退，仅状态保底与显式空串可区分。旧占位可撤销，旧回调不能提前确认新槽，内存与临时文件中的新结果在落盘前持续可读。
- [ ] **参数证明与双卡操作**　上游已替换、路径改写、预览、来源变化及缺证缓存均不得误启用预填或重跑。验证具备有效证明的完整回读可恢复资格。复用 ID 的两条测试记录能分别定位、展开、折叠、回放，目标不存在时不误选。
- [ ] **其余 Layer 1–5 验收**　非 MCP/MCP 原子交付边界、旧端包装工具保守摘要、Plan 结构化正文优先、WorkTape 纯清除、MCP 来源标记与逐片换源、LSP 反例、HTML 零自动图片加载、去媒体后 512 B 跨页回读、50 条帧引用预算、7 项 Changes 回归、多块用户消息按位合并、双同 ID 子会话缓存隔离及兄弟卡引用稳定均通过。生产源码无 `toolFields()` 残留调用。
- [ ] **流式带宽与超帧安全实测**：50 ms 模拟时钟 1 MiB `OutputSink.preview()` 压测四项指标达标且末帧完整；883,337 B 组合超帧拆分严格 `<= 768 KiB`；96 KiB `out://` 正文在前台与 Host 双回放均保留开头；512 KiB 单调流跟尾无冻结；Phase C Bash 独立非 PTY 草稿在多行/尾换行/切目标前 `api.write`/`term.paste`/带命令终端创建均为 0 次（无有效证明时仅允许查看和复制公开内容）。
- [ ] **视觉与交互专项验收（亮/暗双主题）**：
  - 行动工具轻容器顶栏（复制/折行/拉大/独立浮窗）与 `.md-code` 观感统一；思考卡保持安静细左竖线并可复制/拉大；
  - 出错工具行头保持**全行红**，展开顶部清晰呈现红色错误摘要条；
  - 折叠摘要行具备显式展开箭头及失败/LSP/拦截角标，运行态行头实时展示子阶段与 `1s` `<LiveElapsed>`；
  - Edit 行内字符级差异高亮清晰且失败文件仅展示不计入 Changes；Grep/Find 仅在可靠命中区间居中裁切；MCP 徽章优先取结构化 `serverName`/`mcpToolName` 且三层排布清晰；全界面 0 处未汉化英文 `<Kv>` 标签。
- [ ] **多端真机与恢复边界实测**：验证桌面独立 Host（Windows / macOS / Linux）、Web、SSH 与 WSL 下的同 Host 切后台回放（含回放未命中回退重取基线）、本机冷归档平权、Host 崩溃后已落盘历史与 `readBlock` 重定位，以及 SSH/WSL 离线目录点击先重连再读正文流程。
- [ ] **性能、双语、预览与门禁全绿**：`npm run check -- --only arch --only selects --only motion`、`npm run check -- --production` 与 `npm run perf:streaming` 全绿，亮/暗双主题在 `preview=1`（`marks=on/off`）与真实模式下完成同页 `zh → en → zh` 实时切换零丢态。
