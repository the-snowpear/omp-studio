# 对话架构与维护指南

[架构总览](../../architecture.md) · [Host 与 Bridge](../runtime-bridge-and-host.md) · [Renderer 与工作台](../renderer-and-workbench.md) · [功能代码索引](../../../doc/feature-index.md)

本文按一条消息从发送到归档的过程说明四个子系统如何配合。四线合流时的基线为 OMP 19.5.0 的 `studio.28`，当前 Runtime 修订见 [series.json](../../../omp-patch/patches/series.json)。修改行为时先查下表，再顺着对应的代码入口核对。设计稿中的版本、行号、待办与性能数字反映各自的评审时点。

| 要解决的问题 | 当前实现 | 设计依据 | 验收与排查 |
| --- | --- | --- | --- |
| 首次发送慢、断线后投递状态不确定 | [启动与投递](#submission) | [桌面响应 v1.2.1](studio-responsiveness-architecture.md) | [独立 Host、流控与恢复记录](studio-responsiveness-results.md) |
| 正文被裁剪、切换时跳动、语法高亮 | [正文与回读](#content) | [内容解析 v3.1](conversation-content-architecture.md) | [渲染基线与 Phase 5 验收](conversation-content-baseline.md) |
| 目录刷新、离线缓存、完成徽章 | [目录与提醒](#directory) | [对话目录 v1.2](sidebar-directory-architecture.md) | [目录基准与验证边界](sidebar-directory-perf-results.md) |
| 工具输出、变更数字或计划归属有误 | [工具与评审](#tools) | [工具链与投影 v1.2.5](toolchain-parsing-architecture.md) | [投影与交互回归](#verification) |

<a id="handoff"></a>

## 一次对话经过哪些模块

```mermaid
flowchart TD
  Input["Composer 与 Outbox"] --> Broker["Host 会话协调器与投递日志"]
  Broker --> Runtime["会话 Runtime"]
  Runtime --> Live["实时事件与公开投影"]
  Runtime --> Disk["会话 JSONL"]
  Disk --> Archive["Host 冷归档读取"]
  Disk --> Index["会话目录索引"]
  Live --> Replay["Host 合流与回放"]
  Live --> Residents["常驻会话状态"]
  Replay --> Store["ConversationStore"]
  Archive --> Store
  Store --> Body["时间线、正文与工具卡"]
  Residents --> Attention["活动中心、任务栏与托盘"]
  Residents --> Directory["目标与项目目录"]
  Index --> Directory
  Body -. "用户请求完整字段" .-> Read["BlockReader → session.transcript.readBlock"]
```

[早期双线合并方案](architecture-integration-plan.md) 记录启动与内容两条线的接口约定。目录和工具链加入后，定位问题先确认是哪一类身份发生了变化。

| 范围 | 识别依据 | 失效时的处理 |
| --- | --- | --- |
| 连接与目录 | 执行目标、Host 权威身份、连接代次、工作区修订号 | 丢弃迟到页，重新对账，离线目录只读 |
| 首发与持久消息 | 提交 ID 关联本地发送、Host 回执和落盘用户消息 | 恢复时先核对已受理的提交，避免重复发送 |
| 工具调用 | 在会话内用 `toolOwnerKey(itemId, toolCallId)` | 旧数据缺少唯一归属时不给其他调用补结果 |
| 被省略的字段 | 读取上下文、原始块位置、字段版本与来源 | 切换会话或分支时取消旧读，重新校验公开范围 |

<a id="submission"></a>

## 启动、首发与重连

1. [桌面客户端](../../../apps/desktop/src/web/client.ts) 连接独立的 [Host 进程](../../../apps/desktop/src/web/daemon.ts)。桌面独占时使用本机认证管道。开启共享时沿用同一进程，保留当前会话与终端。
2. [Outbox](../../../apps/renderer/src/composer/outbox.ts) 建立发送记录。[会话协调器](../../../apps/desktop/src/conversation-coordinator.ts) 与[投递日志](../../../apps/desktop/src/delivery-journal.ts) 管理送达。用户消息落盘时，常驻会话订阅用 `clientSubmissionId` 和 `itemId` 确认投递。接收请求和执行完毕是两个时点。
3. [流控](../../../apps/desktop/src/remote/traffic.ts) 为中止、审批等控制请求预留容量。正文分页和字段回读走 `bulk`。大响应可以分片，事件流保持顺序。
4. [Web 传输](../../../packages/transport-web/src/browser-client.ts) 断开时清理旧 socket 的回调，重建所属上下文和订阅。支持目录推送的连接等待 `events.ready`，旧端有兼容回退。[客户端](../../../packages/client/src/studio-client.ts) 保留可恢复订阅，在中断窗口拒收过期事件。

<a id="content"></a>

## 正文、媒体与按需读取

实时投影、Runtime 历史和 [Host 冷归档](../../../packages/studio-host/src/session-archive-reader.ts) 共用[公开投影规则](../../../packages/studio-protocol/src/contracts/transcript-projection.ts)和[帧预算](../../../packages/studio-protocol/src/contracts/transcript-budget.ts)。先确定公开内容、块位置与字段版本，再按编码字节装帧。目录可见性复用角色规则，列表扫描无需装载整篇正文。

| 约束 | 计费范围 |
| --- | --- |
| 768 KiB | [对话页与事件](../../../packages/studio-protocol/src/contracts/conversation.ts) 的编码预算，包含信封和元数据 |
| 2 MiB | [Host 回放](../../../packages/studio-host/src/conversation-events.ts) 单会话上限 |
| 16 MiB | 远端底层传输帧上限，不能据此扩大对话页 |
| 2,000 条或 24 MiB | [Renderer 会话窗口](../../../apps/renderer/src/conversation/conversationStore.ts) 的默认上限 |

[正文引擎](../../../apps/renderer/src/content/) 按内容来源选择渲染策略。代码着色使用 Shiki Worker。MCP 正文使用受限策略，不自动加载外部图片。用户请求展开时，[块读取器](../../../apps/renderer/src/content/blockReader.ts) 按原始位置读取可公开的字段，逐片核对版本。标记为不可读的内容保持摘要，脱敏和截断分别提示。

<a id="directory"></a>

## 目录、完成徽章与系统提醒

[SessionCatalogIndex](../../../packages/studio-host/src/session-catalog-index.ts) 从会话文件构建历史索引，SQLite 缓存可重建。只有明确订阅的连接接收 `history.changed`。该事件驱动[目录控制器](../../../apps/renderer/src/sidebar/directory/targetController.ts)对账，在客户端推进游标，避免触发整个工作台重绘。

[常驻会话](../../../apps/desktop/src/runtime-session.ts) 通过同一条对话事件订阅处理投递、工具集成和[提醒身份](../../../apps/desktop/src/resident-attention.ts)。[共享比较规则](../../../packages/client-contract/src/read-models.ts) 忽略单纯的时间戳跳动，保留结局、新等待周期和终态事件的变化。

- **侧栏**按目标和项目隔离。[完成标记](../../../apps/renderer/src/sidebar/directory/completedTracker.ts) 只认连续观测到的新成功终态，即使压缩掩盖了运行阶段也能识别。单独压缩、重放旧结果和重连基线不点亮标记。没有终态 ID 的旧 Host 只在运行转空闲时按可用的结局信息判断。绿点与「已完成」默认保留到查看或再次发送；在「设置 → 对话与输入 → 会话操作」可选 10 分钟自动清除。侧栏选中不等于已读：真实会话以[工作台正文](../../../apps/renderer/src/workbench/WorkbenchCanvas.tsx)加载完成并在前台可见为准。目录按原完成时间处理过期，不改变排序，也不依赖系统通知。
- **系统提醒**按目标和会话区分。[活动协调器](../../../apps/renderer/src/notifications/useActivityCoordinator.ts) 从所属项目目录补齐标题。只有实际加载的正文在可见、获得焦点的窗口内，才会自动确认该会话已读。切换语言、更新工具进度或重新挂载通知组件都不代表新消息。

<a id="tools"></a>

## 工具链、文件变更与计划评审

[工具注册与适配器](../../../apps/renderer/src/conversation/tools/) 处理工具的显示。运行中读取实时输出，终态优先采用结算结果。后台作业可以跨轮完成，回放按所属调用隔离。普通工具保留最近输出，正式回复 `out://` 保留开头。

| 版本节点 | 已实现行为 |
| --- | --- |
| `studio.26` | 所属调用贯通、流式回放、MCP 公开投影与字段回读。Renderer 拆分 11 个领域适配器，覆盖 43 项工具。 |
| `studio.27` | 仅 write、edit、eval、bash 提供受控参数预览。正式回复写入沿用回复链路。预览只用于显示，不计入执行参数、结果或文件变化。 |
| `studio.28` | 修复连续编辑、内部路径过滤、大写入统计和嵌套计划提交。支持重新打开暂时关闭的评审。 |

[变更提取](../../../apps/renderer/src/conversation/tools/extractChanges.ts) 优先使用父级已观察到的净变化。同一路径多次修改只有在证实复原时才省略，无法精确计算时标明部分变更。参数或结果被裁剪时使用授权摘要中的统计。内部 URI 在解析为绝对路径前即被排除。

时间线仅展示计划标题。[计划解析](../../../apps/renderer/src/conversation/planExtraction.ts) 按执行顺序处理原生、XDev 及 Bash / Eval 嵌套调用。结构化正式计划优先于草稿和短回执。[点击分发](../../../apps/renderer/src/workbench/usePlanNavigation.ts) 区分三种状态。

- 待评审或临时关闭的当前版本重新展开原评审区，可阅读、编辑、批注和批准执行。
- 已执行、已否决、已请求修改或已被更新版本替代的计划优先打开 Studio 中的 Markdown 文件。
- 历史文件不可访问时，用原弹窗只读展示该版正文。挂载和滚动不会触发大计划正文回读。

Bash 的命令预填仍进入独立草稿。点击预填不会连接 PTY 或执行命令。计划卡和工具卡的外观见[流式视觉规格](../../../doc/streaming-visual-spec.md)。

<a id="directory-history"></a>

## 旧目录模块去了哪里

目录设计稿引用的旧代码可通过 `git show e4d9cf27:apps/renderer/src/sidebar/文件名` 查询。当前改动从下列入口开始。

| 设计稿中的旧文件 | 现行入口 |
| --- | --- |
| `useProjectHistories.ts`、`TargetProjectHistory.tsx` | [目标连接与对账](../../../apps/renderer/src/sidebar/directory/targetController.ts)、[项目投影](../../../apps/renderer/src/sidebar/directory/projectStore.ts) |
| `ForkTreeRow.tsx` | [树投影](../../../apps/renderer/src/sidebar/directory/treeProjection.ts)、[虚拟目录行](../../../apps/renderer/src/sidebar/directory/ConversationThreadRow.tsx) |
| `provisionalThread.ts` | [草稿标题](../../../apps/renderer/src/composer/draftSanitize.ts)、[提交与持久行身份](../../../apps/renderer/src/sidebar/directory/identity.ts) |
| `useSidebarActivity.ts` | [完成状态](../../../apps/renderer/src/sidebar/directory/completedTracker.ts)、[活动中心](../../../apps/renderer/src/notifications/useActivityCoordinator.ts) |

<a id="verification"></a>

## 回归入口

| 场景 | 可复现依据 |
| --- | --- |
| 首发、终态与目录更新能否同时送达 | [常驻会话联合用例](../../../apps/desktop/test/runtime-residents.test.ts)、[Facade 去重](../../../packages/host-client-api/test/runtime-mirror.test.ts) |
| 断线恢复后会话归属与服务器订阅 | [Web 传输](../../../packages/transport-web/test/server.test.mjs)、[客户端恢复](../../../packages/client/test/reducer.test.ts) |
| 目录未读、远端目标与窗口焦点 | [目录用例](../../../apps/renderer/src/sidebar/directory/__tests__/directory.test.ts)、[活动中心用例](../../../apps/renderer/src/notifications/ActivityCenter.test.tsx) |
| 公开投影、压帧和冷归档 | [投影规则](../../../packages/studio-protocol/test/transcript-projection.test.ts)、[预算](../../../packages/studio-protocol/test/transcript-budget.test.ts)、[冷热对照](../../../packages/studio-host/test/transcript-projection-parity.test.ts) |
| 计划重开与文件变更 | [计划卡行为](../../../apps/renderer/src/conversation/TranscriptContent.plans.test.tsx)、[变更统计](../../../apps/renderer/src/conversation/tools/__tests__/extractChanges.test.ts) |

性能复测见[流式性能维护](../../performance.md)。涉及跨设备接入或模型网络出口的未来工作，先看[待实施方案](../../../doc/README.md#proposals)。
