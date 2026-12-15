# OMP Studio 上游 v19.5.0 适配技术方案与完整执行计划

- **关联 PRD**：[`doc/omp-19.5.0-adaptation-prd.md`](./omp-19.5.0-adaptation-prd.md)
- **后端实装台账**：[`doc/omp-19.5.0-contract-ledger.md`](./omp-19.5.0-contract-ledger.md)（**Phase 1 后端已交付并同步至远端**，真实字段与微调以此台账及仓库内已落地契约源码为准）
- **当前基线**：OMP Studio `v0.2.16` / 上游 `can1357/oh-my-pi` `v19.4.3`（`95ebe3e61da61c2d6e1bfaee8e95f604db5312f0`，`studio.6`）
- **目标上游**：`can1357/oh-my-pi` `v19.5.0`（`a5f826f1852f60006122faf97da8a784dee50396`，Phase 1 已收口至 `19.5.0-studio.5`）
- **协作架构**：**云端前端直连后端真实契约 + 本地总编排终验合龙**
  - **后端 Worker & 总编排（GPT Astra）**：已在 `feat/omp-19.5.0-backend` 完成 Phase 1（B0 → B5）全量后端、上游 `v19.5.0` 升级、权威契约与补丁重放；后续负责合并远端 `origin/feat/omp-19.5.0-frontend` 并执行 Phase 2 关联调优、Canary 构建、Bridge 探针与 Chromium GUI 验收。
  - **前端 Worker（Claude Opus，云端执行）**：直接拉取 `origin/feat/omp-19.5.0-frontend`（已包含全部 4 份文档与真实 `v19.5.0` 后端契约包），严格仅修改 `apps/renderer/**` 与 `doc/omp-19.5.0-frontend-delivery.md`，无需临时垫片，直连真实协议完成全 5 个模块交付后推送回 `origin/feat/omp-19.5.0-frontend`。
- **完成边界（Definition of Done）**：对标 `v19.4.3` 完整本地闭环——本地集成分支 + 全量源码/生产门禁 + `omp:verify:patches` + Windows x64 Canary & Bridge 探针 + Chromium 开发 Harness（`?surface=195` × 3 模式 × `zh→en→zh` × `760×900`）；**不修改 Studio 版本号 `0.2.16`、不打 Tag、不推远端、不覆盖本机已安装版**。
- **文档日期**：2026-12-11

---

## 1. 总体架构与双 Worker 解耦策略

### 1.1 核心难题与解法

两个 Worker 会在独立会话中**各自一个提示词跑到底、执行期间无实时通信**，最后由后端 Orchestrator（GPT Astra）合并分支并完成关联调优。如果处理不当，会面临三个致命问题：

1. **共享契约文件合并冲突**：若两边同时修改 `packages/studio-protocol/` 或 `packages/client-contract/`，合并必然冲突。
2. **前端独立编译与测试阻塞**：前端启动时本地工作树里的 `@omp-studio/studio-protocol` 与 `@omp-studio/client-contract` 仍处于 `v19.4.3`（若与后端并发启动），直接引用新命令/新字段会触发 TS 编译失败。
3. **上游精确内部 API 未知风险**：`v19.5.0` 源码在后端执行 `M0` 拉取 submodule 后才能看到全部精确导出（如 `auto-graph` 新导出、上游 `cfg*` 符号、`onProviderRetry`/`stallSignal` 事件结构、`/perf` 存储 API）。

**架构解法：唯一写区隔离 + 权威契约蓝图 + 前端单一适配缝（Adapter Seam）**

```
┌─────────────────────────────────────────────────────────────────────────┐
│                    本文档 §2：权威契约蓝图（Canonical Spec）                │
│         精确约定新 Operation Kind、Capability ID、事件与只读模型形状         │
└───────────────┬─────────────────────────────────────────┬───────────────┘
                │                                         │
                ▼                                         ▼
┌──────────────────────────────────────┐  ┌──────────────────────────────────────┐
│  后端 Worker / Orchestrator (Astra)   │  │      前端 Worker (Claude Opus)        │
│  分支：feat/omp-19.5.0-backend        │  │  分支：feat/omp-19.5.0-frontend       │
│  独占写区：                            │  │  独占写区：                            │
│  • omp-patch/**                      │  │  • apps/renderer/**                  │
│  • packages/**                       │  │  • doc/omp-19.5.0-frontend-delivery.md│
│  • apps/desktop/**                   │  │                                      │
│  • scripts/** / catalog/**           │  │  关键设计：唯一适配缝                 │
│  • doc/omp-19.5.0-contract-ledger.md │  │  apps/renderer/src/client/           │
│                                      │  │    runtimeExtensions.ts              │
│  Phase 1 绝不触碰 apps/renderer/**    │  │    runtimeExtensionTypes.ts          │
│  若上游迫使字段微调，记入 contract-ledger│  │  所有新 UI 组件只从此缝读/调，零散装 as │
└───────────────┬──────────────────────┘  └───────────────┬──────────────────────┘
                │                                         │
                └──────────────────┬──────────────────────┘
                                   ▼
┌─────────────────────────────────────────────────────────────────────────┐
│            Phase 2：合入与关联调优（GPT Astra 作为 Orchestrator）          │
│  1. git merge feat/omp-19.5.0-frontend（写区严格不相交 → 零冲突）          │
│  2. 将 runtimeExtensions.ts / runtimeExtensionTypes.ts 切为直连真实协议    │
│     并按 contract-ledger.md 一次性消解任何上游引起的细微字段差异            │
│  3. 对齐 vendor-auto-graph.ts / vendor-primitives.d.ts / Registry 预览   │
│  4. 跑通全量门禁 + omp:verify:patches + Canary + Bridge 探针 + GUI 验收   │
└─────────────────────────────────────────────────────────────────────────┘
```

> **双向兼容特性**：若用户选择“先跑完 Astra，再基于 Astra 分支启动 Opus”，Opus 只需在第一步检查 `@omp-studio/studio-protocol` 是否已导出新契约——若已存在，`runtimeExtensions.ts` 直接绑定真实契约类型；若尚在 `v19.4.3` 基线，则启用内置类型映射与受控桥接。两种执行顺序完全兼容。

### 1.2 绝对不可违背的仓库架构红线

两个 Worker 均须严守 `AGENTS.md` 与 `scripts/architecture.test.mjs` 的自动门禁规则：

1. **禁止版本命名生产文件**：`packages/*/src` 与 `apps/renderer/src/settings` 严禁出现 `/runtime\d+/i` 命名文件（所有新文件按业务功能命名，如 `tan.ts`、`session-tree.ts`、`extensions-layer.ts`、`runtimeExtensions.ts`）。
2. **输入校验只留一处**：
   - Runtime 操作只在 overlay `*-protocol.ts` / `workbench-protocol.ts` / `runtime-views-protocol.ts` 校验。
   - `packages/studio-protocol/src/contracts/*.ts` 禁止新增 `throw`（白名单固定为 5 个历史文件）。
   - 全仓禁止定义 `validate*Result` / `validate*Event` / `assert*Result` / `parse*Event`（除 `parseStudioEventEnvelope`）。
   - Facade 只保留 `rejectPrivateOperationFields`，不做重复参数预检。
3. **契约同步与能力降级**：
   - 修改 `packages/studio-protocol/src/contracts/*.ts` 后必须执行 `node scripts/sync-studio-protocol.mjs`。
   - **所有 `v19.5.0` 新增能力 ID 严禁加入 `FULL_PARITY_REQUIRED_CAPABILITIES`**，确保 `< v19.5.0` 旧版或远端 SSH Runtime 可正常连接并自动隐藏/降级新入口。
   - 新增的每一个 `RUNTIME_VIEW_KINDS` 必须同步加入 `packages/host-client-api/src/facade/runtime.ts` 的 `RUNTIME_VIEW_QUERIES`。
4. **Seam Port 方向冻结**：`omp-patch/patches/*.patch` 不得新增深层上游到 `studio/` 的反向导入；若确需接缝，沿用 `runtime-ports.ts` 组合根注入并只在 `scripts/omp-seam.mjs` 登记路径，补丁一律由 `npm run omp:patches:regen` 生成。
5. **Renderer 门禁红线**：
   - 普通单选必须用 `AppSelect`（禁止裸 `<select>`，`npm run check:selects`）。
   - 动效严守 `styles/tokens.css`、`styles/motion.css`、`src/motion.ts`（禁止字面时长、裸 `ease*`/`cubic-bezier()`、`transition: all`、组件内 `@media (prefers-reduced-motion)`，`npm run check:motion`）。
   - `PREVIEW_MODE_SWITCH_ENABLED` 保持 `false`，禁止造第二套开关；所有新表面必须同时实现**真实路径**与 **Preview 路径**，且 `?marks=off` 隐藏全部演示徽章与演示 toast。
   - 所有新增用户可见文案必须双语齐全（`i18n/locales/zh.ts` 与 `en.ts`），组件使用 `useI18n()`，同页 `zh → en → zh` 切换不丢草稿、不改图片身份、不重置表单/对话框状态。
   - 禁止在 `apps/renderer/src/` 中相对导入 `omp-patch/vendor/` TS 源码或导入 Node/`electron`。
6. **缓存与安全边界**：
   - 若本机存在 `.tools/build-cache/run.cjs`，构建、测试、依赖安装优先经 `node .tools/build-cache/run.cjs <cmd>` 执行，避免污染 C 盘。
   - 严禁在应用了 patch 的 vendor 上运行 `git submodule update`；严禁 `git reset --hard`；严禁触发真实付费模型调用或真实 OAuth 外部登录。

---

## 2. 权威契约蓝图（Canonical Contract Blueprint）

本节是前后端解耦开发的**单一契约真值**。
- **GPT Astra** 必须严格按本节的 Operation Kind、Event Kind、Capability ID 与数据结构名在 `packages/studio-protocol` 和 `packages/client-contract` 中落地；若上游 `v19.5.0` 真实实现迫使某个字段微调，必须向后兼容扩展并逐条记入 `doc/omp-19.5.0-contract-ledger.md`。
- **Claude Opus** 必须严格按本节的类型在 `apps/renderer/src/client/runtimeExtensionTypes.ts` 与 `runtimeExtensions.ts` 中编码，确保 Phase 2 合入时几乎零改动直连。

### 2.1 新增 / 扩展操作总表（Queries & Commands）

| 模块 | 操作 Kind | 分类 / 路由 | 能力门控 ID（非必需） | 核心输入 | 核心返回 | `< v19.5.0` 降级策略 |
|---|---|---|---|---|---|---|
| M1 提及 | `composer.mentions.read`（扩展） | RuntimeView Query | `composer.mentions.read` | `{ sessionId, query, scope? }`（`scope` 新增 `"int"`、兼容 `"mcp"` 别名） | `ComposerMentionResult`（item 新增 `deprecatedPrefix?`, `canonicalPrefix?`, `capabilityActivation?`） | 按现有 `mcp` 分类工作，不显示 `@int:` 能力激活 |
| M1 `proc://` | `resource.read`（扩展） | Workbench Read | `resource.read` | `{ sessionId, uri }`（白名单新增 `proc://`） | `ResourcePage` | 提示旧版 Runtime 不支持 `proc://` 预览 |
| M1 扩展分层 | `extensions.layers.get` | Workbench Read（Host 兜底） | `extensions.layers.get` | `{ sessionId? }` | `ExtensionLayersReadResult` | Host 读本地 `config.yml` 或显示需升级提示 |
| M1 扩展分层 | `extensions.layers.set` | Workbench Command（Host 兜底） | `extensions.layers.set` | `{ sessionId?, id, enabled, scope: "global" \| "project" }` | `ExtensionLayersMutationResult` | 仅修改目标层，绝不静默无响应 |
| M2 迁移目录 | `session.move` | Workbench Command | `session.move` | `{ sessionId, targetPath }` | `{ moved: true; cwd: string; silent: boolean }` | 回退 `operator.invoke("builtin.move")` 或禁用并提示 |
| M2 会话秘密 | `secrets.session.list` | Workbench Read | `secrets.session.list` | `{ sessionId }` | `{ items: SessionSecretMeta[] }` | 隐藏会话秘密逐条移除区 |
| M2 会话秘密 | `secrets.session.remove` | Workbench Command | `secrets.session.remove` | `{ sessionId, ref: number \| string }` | `{ removed: true; ref: string }` | 提示需升级至 `v19.5.0` |
| M2 本地交接 | `session.handoff.local.prepare` | Workbench Read | `session.handoff.local` | `{ sessionId, customInstructions? }` | `LocalHandoffBrief` | 隐藏本地交接选项或提示需升级 |
| M2 本地交接 | `session.handoff.local.commit` | Workbench Command | `session.handoff.local` | `{ sessionId, brief: string }` | `{ handedOff: true; sessionId: string; newSessionId: string }` | 同上 |
| M2 循环保草稿 | `loop.draftHold` | RuntimeView / Control（轻量） | `loop.draftHold` | `{ sessionId, holding: boolean }` | `{ holding: boolean }` | 旧 Runtime 静默忽略 |
| M3 `/tan` | `tan.start`（扩展） | Composite Command | `tan.start` | `{ work: string; name?: string }` | `{ jobId, agentId, status, tan?: TanSessionView }` | 回退旧版仅启动后台子代理 |
| M3 `/tan` | `tan.list` | RuntimeView Query | `tan.live` | `{ sessionId }` | `{ items: TanSessionView[] }` | 不显示内联实时卡片 |
| M3 `/tan` | `tan.get` | RuntimeView Query | `tan.live` | `{ sessionId, tanId }` | `{ tan: TanSessionView }` | 同上 |
| M3 `/tan` | `tan.followUp` | Workbench Command | `tan.live` | `{ sessionId, tanId, text, images? }` | `{ tan: TanSessionView; followUpId: string }` | 隐藏卡片内追问输入框 |
| M3 `/tan` | `tan.abort` | Workbench Command | `tan.live` | `{ sessionId, tanId }` | `{ tan: TanSessionView }` | 回退 `agent.kill` / `job.cancel` |
| M4 分支图 | `session.tree.graph` | RuntimeView Query | `session.tree.graph` | `{ sessionId }` | `SessionBranchGraph` | `RewindDialog` 回退为 19.4.3 基础文件回退弹窗 |
| M4 分支对比 | `session.tree.compare` | RuntimeView Query | `session.tree.graph` | `{ sessionId, forkPointId, branchLeafIds? }` | `SessionBranchComparison` | 隐藏并排对比视图 |
| M4 细粒度回退 | `session.rewind.preview` / `execute`（扩展） | RuntimeView / Session Command | `session.rewind.fineGrained` | 追加 `granularity?`, `blockIndex?`, `toolCallId?`, `stopInFlight?`, `summarizeBranch?`, `summaryInstructions?`, `reopenAsk?` | 兼容扩展 `SessionRewindPreview` / `SessionRewindResult` | 仅允许按用户消息回合回退 |
| M4 外部导入 | `session.import.list` / `execute`（扩展） | Upgrade Command | `session.import.agy` | `source` 放宽含 `"agy"`；追加 `scope?: "project" \| "all"`, `targetWorkspaceId?`, `targetCwd?`, `triggerTurn?: false` | 兼容扩展列表（含 `matchesCurrentProject`, `model`, `thinkingLevel`） | 导入面板中 Antigravity 标签显示单行升级提示 |
| M5 实时请求诊断 | `diagnostics.request.read` | RuntimeView Query | `diagnostics.request.read` | `{ sessionId, agentId?, mode?: "request" \| "raw-sse" \| "logs", cursor? }` | `LiveRequestDiagnostics` | 隐藏 `/debug request` 面板，提示需升级 |
| M5 中止重试 | `diagnostics.request.abortAndRetry` | Workbench Command | `diagnostics.request.read` | `{ sessionId, agentId? }` | `{ retried: true }` | 回退为 `core.abort` + `turn.retry` |
| M5 性能采样 | `diagnostics.perf.read` | Workbench Read | `diagnostics.perf.read` | `{ sessionId, days?: number }` | `PerfSamplingReport` | 诊断中心 Perf 标签显示单行升级提示 |
| M5 性能导出 | `diagnostics.perf.export` | Workbench Command | `diagnostics.perf.read` | `{ sessionId, days?: number; anonymize: true }` | `ProcessCaptureResult` | 同上 |

### 2.2 核心扩展数据结构（契约文件落点）

#### (A) `packages/studio-protocol/src/contracts/state.ts`（`OperatorStateSnapshot` 可选增量字段）
```ts
export interface SessionEnabledCapabilities {
  readonly browser?: { readonly active: boolean; readonly pageCount?: number; readonly mode?: "managed" | "relay" };
  readonly computer?: { readonly active: boolean; readonly observing?: boolean };
  readonly integrations?: ReadonlyArray<{
    readonly name: string;
    readonly label?: string;
    readonly status: "connected" | "connecting" | "disconnected" | "error";
  }>;
}

export interface RequestStallTimelineEntry {
  readonly at: number;
  readonly kind: string;
  readonly detail?: string;
}

export interface RequestStallState {
  readonly requestId?: string;
  readonly agentId?: string;
  readonly phase: "waiting-response" | "retrying" | "waiting-first-event" | "silent";
  readonly stalledSince: number;
  readonly silentMs: number;
  readonly keepaliveCount: number;
  readonly eventCount: number;
  readonly eventsPerSecond?: number;
  readonly retry?: {
    readonly attempt: number;
    readonly maxAttempts: number;
    readonly nextRetryAt: number;
    readonly status?: number;
    readonly message?: string;
  };
  readonly timeline?: readonly RequestStallTimelineEntry[];
}

// OperatorStateSnapshot 新增可选字段：
// sessionCapabilities?: SessionEnabledCapabilities;
// requestStall?: RequestStallState;
```

#### (B) `packages/studio-protocol/src/contracts/tan.ts` & `protocol.ts`（新增事件 `tan.changed`）
```ts
export type TanStatus = "running" | "completed" | "parked" | "aborted" | "failed";

export interface TanFollowUpEntry {
  readonly id: string;
  readonly prompt: string;
  readonly reply?: string;
  readonly status: "running" | "completed" | "failed";
  readonly startedAt: string;
  readonly completedAt?: string;
  readonly usage?: StudioAgentUsage;
  readonly error?: string;
}

export interface TanSessionView {
  readonly tanId: string;
  readonly name: string;
  readonly agentId: AgentId;
  readonly jobId?: JobId;
  readonly parentMessageId?: string;
  readonly status: TanStatus;
  readonly work: string;
  readonly activity?: string;
  readonly report?: string;
  readonly startedAt: string;
  readonly completedAt?: string;
  readonly durationMs?: number;
  readonly usage?: StudioAgentUsage;
  readonly followUps: readonly TanFollowUpEntry[];
  readonly canFollowUp: boolean;
  readonly error?: string;
}
// StudioBridgeEvent 新增：{ kind: "tan.changed"; tan: TanSessionView }
// ClientEntitiesState（packages/client/src/reducer.ts）新增：readonly tans: Readonly<Record<string, TanSessionView>>
```

#### (C) `packages/studio-protocol/src/contracts/agents-jobs.ts` & `shell-view.ts`（Work Tape / 作业 / 外部代理）
```ts
export interface ShellProgramStep {
  readonly index: number;
  readonly program: string;
  readonly command: string;
  readonly status: "queued" | "running" | "completed" | "failed" | "aborted";
  readonly durationMs?: number;
  readonly exitCode?: number;
  readonly startedAt?: string;
  readonly completedAt?: string;
}

export interface SubagentRetryState {
  readonly attempt: number;
  readonly maxAttempts: number;
  readonly nextRetryAt: number;
  readonly errorSummary?: string;
}

export interface ExternalSourceCapabilities {
  readonly canSteer?: boolean;
  readonly canFollowUp?: boolean;
  readonly canKill?: boolean;
  readonly canRevive?: boolean;
  readonly disabledReasons?: Readonly<Record<string, string>>;
}

// StudioAgentSnapshot 新增可选字段：
// retry?: SubagentRetryState;
// source?: "native" | "extension";
// extensionId?: string;
// extensionName?: string;
// capabilities?: ExternalSourceCapabilities;
// mcpServers?: readonly string[] | "none";
// skillsAllowlist?: readonly string[];
// cacheRetention?: string;

// StudioJobSnapshot 新增可选字段：
// latestLine?: string;
// source?: "native" | "extension";
// extensionId?: string;
// extensionName?: string;
// programChain?: readonly ShellProgramStep[];
// activeStep?: ShellProgramStep;
// changedFilesCount?: number;
```

#### (D) `packages/studio-protocol/src/contracts/conversation.ts`（压缩冷态、步骤摘要、延迟注记、流式 Ask 预览、拒绝摘要）
```ts
export interface TurnLatencyMeta {
  readonly requestId?: string;
  readonly ttftMs?: number;
  readonly totalMs?: number;
  readonly retryCount?: number;
  readonly maxSilenceMs?: number;
  readonly hadSlowResponse?: boolean;
}

export interface SkippedFallbackModel {
  readonly model: string;
  readonly reason: string;
  readonly contextWindow?: number;
}

export interface RefusalDumpSummary {
  readonly eventSequence: readonly string[];
  readonly durationMs: number;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly dumpPath?: string;
}

export interface StreamingAskPreview {
  readonly title?: string;
  readonly partial: boolean;
  readonly questions: ReadonlyArray<{
    readonly id: string;
    readonly prompt: string;
    readonly options?: readonly string[];
    readonly svgFigures?: readonly string[];
  }>;
}

// ConversationCompactionItem 新增：
// method?: "spotlight" | "shake" | "normal" | "handoff" | "idle";
// cold?: boolean;

// ConversationMessageItem 新增：
// stepSummary?: string;
// turnLatency?: TurnLatencyMeta;

// ConversationMessageError 新增：
// skippedFallbackModels?: readonly SkippedFallbackModel[];
// refusalDump?: RefusalDumpSummary;

// ConversationRuntimeEvent "conversation.tool.updated" 新增：
// askPreview?: StreamingAskPreview;
```

#### (E) `packages/studio-protocol/src/contracts/extensions-layer.ts`（扩展分层开关）
```ts
export type ExtensionLayerSource = "builtin" | "user" | "project" | "plugin";
export type ExtensionConfigLayer = "default" | "global" | "project" | "env" | "policy";

export interface ExtensionLayerEntry {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly source: ExtensionLayerSource;
  readonly enabled: boolean;
  readonly locked: boolean;
  readonly lockedByLayer?: ExtensionConfigLayer;
  readonly lockReason?: "disabled-by-global" | "disabled-by-project" | "enabled-by-project" | "policy-locked";
  readonly globalState: "default" | "enabled" | "disabled";
  readonly projectState: "default" | "enabled" | "disabled";
}

export interface ExtensionLayersReadResult {
  readonly items: readonly ExtensionLayerEntry[];
  readonly activeScope: "global" | "project";
  readonly projectAvailable: boolean;
}
```

#### (F) `packages/studio-protocol/src/contracts/session-tree.ts` & `packages/client-contract/src/read-models.ts`（分支图、细粒度回退与历史折叠）
```ts
export interface SessionBranchGraphNode {
  readonly id: string;
  readonly parentId: string | null;
  readonly kind: "user" | "assistant" | "thinking" | "assistantText" | "toolCall" | "ask" | "compaction";
  readonly messageId: string;
  readonly blockIndex?: number;
  readonly toolCallId?: string;
  readonly toolName?: string;
  readonly label: string;
  readonly preview: string;
  readonly createdAt: string;
  readonly onActivePath: boolean;
  readonly lane: number;
  readonly branchCount: number;
  readonly forkedSessionIds?: readonly string[];
  readonly hasAskForm?: boolean;
}

export interface SessionBranchGraph {
  readonly sessionId: string;
  readonly activeLeafId: string | null;
  readonly nodes: readonly SessionBranchGraphNode[];
  readonly emptyBranchesFiltered: number;
  readonly supportsFineGrainedRewind: boolean;
}

export interface SessionBranchComparisonEntry {
  readonly id: string;
  readonly role: string;
  readonly kind: string;
  readonly preview: string;
  readonly toolName?: string;
  readonly isError?: boolean;
}

export interface SessionBranchComparison {
  readonly forkPointId: string;
  readonly branches: ReadonlyArray<{
    readonly branchLeafId: string;
    readonly forkedSessionId?: string;
    readonly label: string;
    readonly firstPrompt: string;
    readonly createdAt: string;
    readonly entries: readonly SessionBranchComparisonEntry[];
  }>;
}

// packages/client-contract/src/read-models.ts — SessionHistoryEntry 新增可选字段：
export interface SessionHistoryBranchSummary {
  readonly branchId: string;
  readonly sessionId?: SessionId;
  readonly leafId?: string;
  readonly parentBranchId?: string;
  readonly depth: number;
  readonly firstPrompt: string;
  readonly lastActiveAt: string;
  readonly isActive: boolean;
}
// SessionHistoryEntry 追加：
// readonly parentSessionId?: SessionId;
// readonly rootSessionId?: SessionId;
// readonly forkPointId?: string;
// readonly branchCount?: number;
// readonly branches?: readonly SessionHistoryBranchSummary[];
```

#### (G) `packages/studio-protocol/src/contracts/process-diagnostics.ts`（`/debug request` 与 `/perf`）
```ts
export interface LiveRequestRetryRecord {
  readonly attempt: number;
  readonly maxAttempts: number;
  readonly at: number;
  readonly status?: number;
  readonly delayMs?: number;
  readonly message?: string;
}

export interface LiveRequestDiagnostics {
  readonly sessionId: string;
  readonly agentId?: string;
  readonly requestId?: string;
  readonly provider?: string;
  readonly model?: string;
  readonly phase: "idle" | "connecting" | "waiting-first-event" | "streaming" | "retrying" | "completed" | "failed" | "aborted";
  readonly startedAt?: number;
  readonly ttftMs?: number;
  readonly elapsedMs?: number;
  readonly keepaliveCount: number;
  readonly eventCount: number;
  readonly eventsPerSecond?: number;
  readonly responseHeaders?: Readonly<Record<string, string>>;
  readonly retries: readonly LiveRequestRetryRecord[];
  readonly timeline: readonly RequestStallTimelineEntry[];
  readonly rawSseLines?: readonly string[];
  readonly logLines?: readonly string[];
  readonly nextCursor?: number;
  readonly truncated?: boolean;
}

export interface PerfHotspotEntry {
  readonly name: string;
  readonly module?: string;
  readonly selfMs: number;
  readonly totalMs: number;
  readonly share: number; // 0..1
}

export interface PerfStallBucket {
  readonly bucketAt: string;
  readonly maxLagMs: number;
  readonly p95LagMs: number;
  readonly stallCount: number;
}

export interface PerfSamplingReport {
  readonly enabled: boolean;
  readonly days: number;
  readonly sampleCount: number;
  readonly summary: {
    readonly totalStalls: number;
    readonly maxLagMs: number;
    readonly avgLagMs: number;
  };
  readonly cpuHotspots: readonly PerfHotspotEntry[];
  readonly eventLoopStalls: readonly PerfStallBucket[];
}
```

#### (H) `packages/studio-protocol/src/contracts/model-services.ts` & `accounts.ts`（Google AI Ultra / 定价 / 下线 / 前沿图）
- `ModelAuthLoginVariant.id`: 放宽为 `string`（保留 `"anthropic-year" | "otari-region" | "google-ai-ultra"` 语义提示）。
- `ModelAuthProviderSummary` 新增：
  - `priority?: number`（Google 置顶）
  - `authStatus?: "active" | "plan-not-enabled" | "ineligible" | "login-disabled" | "quota-exhausted" | "unauthenticated"`
  - `authStatusMessage?: string`, `upgradeUrl?: string`, `deviceBoundDays?: number`, `revokeSupported?: boolean`
  - `quotaExhausted?: { readonly resetAt?: string; readonly fallbackHints?: readonly string[] }`
  - `deprecation?: { readonly status: "sunsetting" | "sunset"; readonly sunsetDate?: string; readonly message?: string }`
- `RuntimeAvailableModel` 新增：
  - `intelligenceScore?: number`（严禁编造，严格取自上游 `v19.5.0` 目录/运行时元数据）
  - `pricingStatus?: "known" | "free" | "unknown"`（无公开费率一律为 `"unknown"`）
  - `extraBodySupported?: boolean`
- `AccountQuotaWindow` / `AccountStatusEntry` 新增：`equivalentListPriceUsd?: number`、`googleSearchGrounding?: boolean`。

#### (I) Dock 面板 ID 扩展（Renderer 独占）
- `apps/renderer/src/dock/types.ts` & `apps/renderer/src/panels/registry.ts`：
  - `PANEL_IDS` 新增 `"request-debug"`（实时请求与原始 SSE 诊断面板，支持右侧/底栏停靠与浮窗）。
  - 新增动态多实例面板族 `TanPanelId = "tan-view:${string}"`（沿用 `DiagramDockInstances` / `agent-detail:` 架构，含 `isTanPanelId`、加入 `isInstancePanelId` 与 `isSessionWindowPanel`、`DockLayout.tanViews`、`tan-open` / `tan-close` action），与主对话流中的 `/tan` 卡片共享同一份 `TanSessionView` 状态。

---

## 3. 五大模块逐项技术落地方案（PRD 1-to-1 全覆盖）

### 3.1 模块一：破坏性变更与默认策略适配（PRD §2）

| 需求项 | 后端落点（Overlay / Host / Desktop） | 前端落点（`apps/renderer/src/`） | 关键技术要点 |
|---|---|---|---|
| **2.1 `@mcp:` → `@int:` 与按会话启用能力** | `contracts/composer-mentions.ts`, `runtime-views-protocol.ts`, `services/composer-mentions-service.ts`, `state-projector.ts`（投射 `sessionCapabilities`） | `composer/{mentionScopes,mentions,MentionMenu,ChipComposer,richTextAdapter}.ts(x)`, `conversation/UserMessageBody.tsx`, 新建 `workbench/SessionCapabilitiesBar.tsx` 替换 `AppTopbar.tsx` 内原浏览器提示槽位 | 键入 `@mcp:` 时菜单顶部显示软引导横幅，Enter/点击一键转为 `@int:`；发送 `@browser`/`@computer`/`@int:<name>` 后不自动弹面板；多项能力激活时顶栏自动聚合为紧凑胶囊 + 展开气泡，一键聚焦对应 Dock 面板。 |
| **2.2 后台作业重构、底部摘要与托盘语义** | 移除 `async.enabled`, `bash.autoBackground.*`, `eval.autoBackground.*`, `bash.reapBackground`；`resources-protocol.ts` + `resource-service.ts` 接入 `proc://`；`job-service.ts` + `job-inspect.ts` 投射 `latestLine` 及重定向文件/管道输出源；`apps/desktop/src/tray.ts` 仅统计 Agent | 清理 `settings/registry/*` 废弃项；新建 `conversation/ConversationBackgroundJobStrip.tsx` 紧贴 `ActivityLine` 下方；升级 `backgroundTasks/BackgroundTasksPanel.tsx` 与 `conversation/JobInspector.tsx` 支持输出源 Pin / Follow live；`SpillLink.tsx` / `markdown.tsx` 识别 `proc://`；改造 `notifications/{activityStore,useActivityCoordinator,ActivityCenter}.ts(x)` 仅统计主/子 Agent | 底部作业摘要默认最多显示 3 条 + “查看全部 N 个作业”；支持右键菜单（查看详情 / 取消作业）；左键点击自动聚焦 `Background Tasks` 并定位该作业；**特别注意**：当前 `activityStore.ts` 混入了 `backgroundJobCount` 且漏计了子代理，本轮必须彻底修正为“仅主代理 + 运行中子代理”。 |
| **2.3 废弃设置清理、默认策略与扩展分层开关** | 清理 `encourageEdits` 与 Carry Foreign Reasoning；同步默认编辑模式 `sloppy`、`compaction.idleEnabled` 默认开、`providers.anthropic.cacheKeepalive` 默认开；`session-transcript-service.ts` + `session-archive-reader.ts` 投射 `compaction.method` + `cold`；`runtime-view-service.ts` `session.cache.get` 默认 5 分钟 TTL + `keepaliveActive`；新增 `services/extensions-layer-service.ts`（+ Host `omp-extensibility-adapter.ts` 兜底读写全局/项目 `disabledExtensions`/`enabledExtensions`） | `settings/registry/*` 清理旧项并更新默认文案；`ConversationItemView.tsx` 压缩分隔行显示压缩方式（Spotlight/Shake）及冷态雪花/`[cold]`；`PromptCachePanel.tsx` 缺省按 5 分钟转冷、保活时如实显示热态；`CapabilitiesPage.tsx` 新增「扩展（Extensions）」标签页，按配置层展示并锁定受覆盖项 | 切换某层扩展开关时只写目标层配置，绝不污染全局/项目他层；受覆盖锁定项必须置灰并显示锁定图标、覆盖层来源与调整指引，严禁静默无响应。 |

### 3.2 模块二：对话流与输入框体验增强（PRD §3）

| 需求项 | 后端落点 | 前端落点 | 关键技术要点 |
|---|---|---|---|
| **3.1 不发草稿执行 Slash + Frecency** | `command-manifest-service.ts` 对齐 `v19.5.0` 内置命令清单与哈希 | `composer/{ChipComposer,CommandMenu,commands,executeSlash}.ts(x)`，新建 `composer/commandFrecency.ts` | 行首键入 `/` 或点击工具栏 `/` 按钮弹出菜单，正文中间的 `/` 按普通字符处理；Enter 直接执行并保留草稿文本与附件；Tab 补全或执行高亮子命令；`localStorage` 持久化时间衰减 Frecency 分数排序。 |
| **3.2 `/move` 目录选择器与快捷续行** | 新增 `session.move`（空会话静默改 cwd 不插迁移行，更新 Host `session-catalog`）；Desktop `chrome-api.ts`/`preload.ts` 提供 `pickDirectory`；暴露 `input.continueShortcuts`（冷/热态可读） | `ChipComposer.tsx` + `WorkbenchCanvas.tsx` 增加轻量目录选择入口（桌面系统文件夹选择器 / Web 路径输入弹窗）；`commands.ts` 补 `/cd` 别名；读取 `input.continueShortcuts` 控制 `.`/`c` 触发及动态提示文案 | `input.continueShortcuts` 清空时 `.`/`c` 当普通文本发送并隐藏快捷续行提示；`/move` 空会话不插对话提示行。 |
| **3.3 Ask 表单全面升级** | `conversation-live-projector.ts` 在 `ask` 工具流式参数到达时解析并推送 `askPreview`；`remote-extension-ui.ts` + `form-presentation.ts` + `ask-attachments.ts` 支持自由文本 / Other / 选项备注粘贴图片与视频路径 | `deck/{AskCard,FormCard,FormFields,AskImages,FormSession,ApprovalCard}.ts(x)` + `conversation/ToolBody.tsx` | 自由文本/Other/选项备注粘贴图片均生成彩色芯片（光标越过、单键删、预览大图），拖入视频按路径插入不卡顿；流式 Ask 边生成边展示问题/选项/SVG 图示；长问题超行阈值折叠 + `Ctrl+O` 展开/收起；Swipe Deck 支持 `↑`/`k` 备注、`s` 跳过、`↓` 回看保答案、悬停圆点预览与点击跳转、折叠态高亮已选项、表格型 Ask 使用各行自身标签。 |
| **3.4 秘密粘贴与会话级保护管理** | `secrets-service.ts` 新增 `secrets.session.list` / `secrets.session.remove`（对齐 `/secrets rm #<n>`）；核对分支/分叉/`/btw`/关开关时已有有效会话秘密占位符持续正确解析 | `composer/{SecretNamePopover,secretPaste,ChipComposer}.ts(x)`、`settings/NamedSecretsPane.tsx`、`composer/commands.ts` | 检测到秘密弹窗新增**“不是秘密 / Not a secret”**选项（直接普通文本粘贴）；秘密管理面板与 `/secrets rm #<n>` 支持逐条移除会话级秘密。 |
| **3.5 步骤摘要、本地交接简报与细节** | `conversation-live-projector.ts` + `session-transcript-service.ts` 投射 `stepSummary`、单条汇总错误 + `skippedFallbackModels`、流式图片尺寸；`handoff-service.ts` 新增 `session.handoff.local.{prepare,commit}`；`loop-service.ts` 支持 `loop.draftHold` 与 steer 不覆写原提示词 | `ConversationItemView.tsx`、`BatchChain.tsx`、`markdown.tsx`、新建 `conversation/LocalHandoffDialog.tsx`、`ChipComposer.tsx`、`WorkbenchCanvas.tsx` | `display.stepSummaries` 开启时于用量行上方展示一句话摘要；`/handoff --local` 打开可审阅可编辑简报弹窗，确认后创建新会话（剔除原始思考与长输出）；流式图片按最终尺寸首帧渲染、连续多图并排展示；行首 Backspace 移除 `?`/`!`/`$` 模式芯片；`/loop` 遇非空草稿等待、主动输入仅单次纠偏、Esc 暂停后下次发送恢复；重试耗尽仅渲染单条清晰错误卡并列出因上下文窗口跳过的备选模型。 |

### 3.3 模块三：并行代理、`/tan` 实时卡片与 Work Tape（PRD §4）

| 需求项 | 后端落点 | 前端落点 | 关键技术要点 |
|---|---|---|---|
| **4.1 `/tan` 内联实时卡片 + Dock 弹出融合** | 新增 `contracts/tan.ts`、`tan.changed` 事件、`client/src/reducer.ts` `entities.tans`；升级 `services/tan-service.ts` + `host/task-adapters.ts` 支持 tangent 名称、`tan.list/get/followUp/abort`（**追问只定向 tangent，绝不唤醒主 Agent**） | 新建 `apps/renderer/src/tan/{TanCard,TanFollowUpCard,TanPanel,TanDockInstances}.tsx` + `tan.css`；`ConversationItemView.tsx` 渲染内联卡片；`dock/types.ts` + `DockContext.tsx` 接入 `tan-view:` 多实例面板 | 卡片以 tangent 名称标识，运行中显示实时活动，完成后展示报告 + 耗时/Token/费用；点击头部展开轻量化追问框，回复以独立跟进卡片呈现；右上角“弹出/停靠”按钮拆出为右侧/底栏/浮窗 Dock 面板，与主对话原卡片实时状态双向同步，关窗后原卡片记录完整保留。 |
| **4.2 Work Tape 程序链拆解与结果持久保留** | `conversation-live-projector.ts`, `session-transcript-service.ts`, `runtime-view-service.ts`, `job-inspect.ts`, `session-archive-reader.ts` 投射 `programChain`、`activeStep`、Eval helper 摘要与等待阶段、后台化 Bash/Eval 最终输出与文件改动（超上限汇总） | `conversation/{ToolBody,toolMeta,ShellView,BatchChain}.ts(x)`、`backgroundTasks/` | 多程序 Bash 卡片标题优先展示程序链（如 `Bash rg · sed · python3`），展开逐项见命令/耗时/退出码；等待控制台显示当前或刚完成步骤；Eval 展示可读 helper 摘要与等待阶段/子代理；后台化任务完成后最终输出与 Edit/Write 卡片在恢复会话、Agent Hub、复制、回退视图持久可见，文件数过多时截断并汇总。 |
| **4.3 子代理树嵌套、共享上下文与细粒度策略** | `agent-hub-service.ts` + `state-projector.ts` 投射 `retry`、`completionPercent`、`sharedContext`；`omp-agent-definitions-adapter.ts` + `settings-registry-service.ts` 支持 `task.agentMcp`/`mcp:`、`skills` 白名单、`task.agentCacheRetentionOverrides`、`task.maxIdleAgents`、`task.pendingJobs`（`handoff`/`block`） | `conversation/BatchChain.tsx`（共享上下文可折叠区）；`agents/{AgentRosterPanel,AgentDetailPanel}.tsx` + `AgentHub.tsx`（父子嵌套树 + 暗色父占位行 + 子代理结束/休眠/停止时平滑退回父代理或主会话）；`SubagentsPanel.tsx` + `settings/TaskDelegationSettings.tsx` | 重试中的子代理必须展示 `retrying 3/10 in 18s: <错误摘要>`，不得误显“正常工作中”；父代理结束而子代理仍在运行时保留暗色父节点占位维持树层级。 |
| **4.4 扩展外部代理与后台作业** | `agent-hub-service.ts` + `job-service.ts` 接入上游 `ctx.startAgent()` / `ctx.startAsyncJob()`，投射 `source: "extension"`, `extensionName`, `capabilities` / `disabledReasons` | `AgentHub.tsx`, `AgentRosterPanel.tsx`, `AgentDetailPanel.tsx`, `BackgroundTasksPanel.tsx`, `ConversationBackgroundJobStrip.tsx` | 展示“扩展来源”徽章；查看实时/历史转录、steer/followUp/终止按真实能力开放，不支持的操作按钮置灰并带明确 tooltip 原因。 |

### 3.4 模块四：回退、分支图、会话历史与外部导入（PRD §5）

| 需求项 | 后端落点 | 前端落点 | 关键技术要点 |
|---|---|---|---|
| **5.1 全功能升级版 `RewindDialog`** | 新增 `contracts/session-tree.ts`；升级 `services/{rewind-service,tree-service}.ts` 新增 `session.tree.graph` / `session.tree.compare`、支持单条消息/思考块/回复文本/单工具调用细粒度回退、过滤空分支、容忍中间系统提醒或模型切换记录、支持停任务/分支摘要/重开 Ask；Host `facade/runtime.ts` 补充衍生分叉会话计数 | 重构 `conversation/RewindDialog.tsx` 并拆出 `conversation/rewind/{ForkMapPane,BranchGraphView,FineGrainedNodeList,BranchComparePane}.tsx` + `rewindCenter.css`；`WorkbenchCanvas.tsx` 将 `/tree` 指向此弹窗的分支图视图 | 左侧分叉地图 + Branches 树图（含同会话分支 + 衍生分叉计数，超出宽度聚焦选中项周边并以 `…` 折叠，`Alt+B` 切换树图/条目列表保定位）；右侧上下键细粒度选点、左右键切换兄弟分支 + **并排对比视图**；保留安全文件恢复与撤销回退；`760×900` 窄窗下左侧自动收起为顶部抽屉/标签。 |
| **5.2 侧栏与「历史」页分支折叠** | `packages/studio-host/src/session-catalog.ts` + `packages/host-client-api/src/facade/history.ts` 解析并增量缓存 `parentSessionId` / `rootSessionId` / `branchCount` / `branches` 摘要 | `sidebar/{AppSidebar,useProjectHistories}.ts(x)` + `HistoryPage.tsx` | 默认折叠为 1 行（点击打开最新活跃分支，行尾显分支数徽章）；左侧栏点击徽章/箭头原地轻展开子分支（首问摘要，一键直达）；「历史」页展开完整分支树，支持 `Home`/`End`/展开快捷键及搜索自动展开命中分支。 |
| **5.3 外部会话导入升级（`agy`）** | `contracts/runtime-upgrade.ts` 放宽 `ForeignSource` 含 `"agy"` 并扩展 `scope: "project" \| "all"` 与目标 cwd；`services/upgrade-service.ts` 接入上游 `agy` 导入与目录过滤；`session-transcript-service.ts` + `session-archive-reader.ts` 确保导入工具卡、todo、Claude `!` Bash 与系统注入过滤按原生呈现 | `SessionImportPanel.tsx` + `history/SessionPortabilityPane.tsx` | 新增 **Antigravity CLI（`agy`）** 标签；默认“当前项目”，一键按钮 + `Tab` 切换“全部项目”；支持指定目标工作目录导入且不自动发起新请求。 |

### 3.5 模块五：模型、账号、自动图表与可观测性诊断（PRD §6）

| 需求项 | 后端落点 | 前端落点 | 关键技术要点 |
|---|---|---|---|
| **6.1 Google AI Ultra、Antigravity 生图与供应商变更** | `model-auth-service.ts`, `account-status-service.ts`, `model-roster-service.ts`, `media-service.ts`, `media-protocol.ts`, `search-credentials-service.ts`, `omp-models-adapter.ts`, `scripts/model-catalog.mjs` | `models/{NativeModelAccessPane,AccountStatusPane,WebSearchPanel,modelPresentation}.ts(x)`, `models/config/{presentation,ProviderControls}.ts(x)`, `ModelConfigPage.tsx`, `media/MediaWorkbench.tsx`, `canvas/` | Google 置顶（位于 Gemini API Key 之前），支持 7 天设备绑定、撤销授权断开、4 类账号状态（计划未开启不强登出 / 不符条件升级引导 / 禁用单独报错 / 月度额度耗尽暂停 + 预计重置时间 + 切 Gemini API Key / Antigravity 引导）、Gemini API 挂牌价等效消耗与 Google Search 接地；接入 Antigravity CLI 生图/改图与 Nano Banana 3 默认值、`compat.extraBody`、`fallbackImageCountBudget`（含 `off`）；改名 **OpenCode Console** / **Umans AI**；Yolo-Auto / Inception 下线提示；Cursor 等无公开费率统一显“定价未知”；新增 `providers.webSearchProviderChoice` 与 Exa `lite`/`full`。 |
| **6.2 Model Hub 价格-智能前沿图** | `scripts/model-catalog.mjs` + `model-roster-service.ts` 提取上游 `v19.5.0` 模型智能分数与价格元数据（禁止编造） | 新建 `models/ModelFrontierChart.tsx` + `modelFrontierChart.css`，嵌入 `ModelConfigPage.tsx`（宽屏常驻右侧、窄屏折叠开关）；`ComposerModelPicker.tsx` 仅加轻量入口按钮 | 已分配角色模型归入独立“已分配（Assigned）”着色组，悬停显角色名/价格/智能分，点击定位或快捷分配；移除过时“最聪明/最便宜/最快”静态标签。 |
| **6.3 5 种新自动表格图表与长 JSON 紧凑预览** | 集成阶段同步 `apps/renderer/vendor-auto-graph.ts` & `vendor-primitives.d.ts` 接入上游 `v19.5.0` `auto-graph`（核对 `svg-source.ts` 冲突） | `conversation/NumericMarkdownTable.tsx`, `graphics/{native-table-chart,SvgFigureImage}.ts(x)`, `conversation/{JsonTree,ToolBody}.tsx`, `preview/ContentGallerySamples.tsx` | 完整支持日历热力图、混合单位计分卡、矩形树图、权衡散点图、桑基图（紧凑刻度/图例可读、不同币种不混轴、`24/24` 正常渲染）；长 JSON 标量紧凑多行排布、布尔数组 `■/□` 指示条 + 少数派计数与索引、超长数组按索引区间分组折叠带预览。 |
| **6.4 20s 卡顿诊断、`/debug request`、`/perf` 与新配置** | `state-projector.ts`, `conversation-live-projector.ts`, `services/process-diagnostics-service.ts`, `process-diagnostics-protocol.ts`, `contracts/process-diagnostics.ts`, `settings-registry-service.ts` | `conversation/{ActivityLine,RequestStallDetails,ConversationItemView}.tsx`, 新建 `diagnostics/{RequestDebugPanel,PerfDiagnosticsPane}.tsx`, `DiagnosticsPage.tsx`, `dock/{types,DockContext}.ts(x)`, `panels/registry.ts`, `composer/{commands,executeSlash}.ts`, `usage/TokenUsagePanel.tsx`, `settings/registry/*` | 20 秒无进展在 spinner 旁显实时阶段/重试倒计时/静默时长/keep-alive 计数，展开见请求 ID/时间线/速率 + 3 按钮（开 `/debug request` Dock、复制诊断、中止并重试 + `F5`/`Alt+R`）；长静默/长 TTFT/重试消息保留可回看注记；悬停回合用量行显 TTFT/总耗时/请求 ID；`/debug request` Dock 跟随当前查看的主/子代理/Advisor 切换，支持 `/debug request`/`raw-sse`/`logs`；诊断中心新增「性能采样（Perf）」标签页 + `dev.perfSampling` + 脱敏导出；新增 `providers.anthropic.dumpRefusals`（含私密日志警示）、`usage.refreshInterval`（`30s`/`1m`/`5m`/`off` 真实控轮询）、`composer.predictionTimeoutMs`（15000ms）、`hindsight.conversationTags`、`browser.relayBrowser`（Chrome/Helium）。 |

---

## 4. 分轨道里程碑执行计划

### 4.1 后端 Worker 轨道（GPT Astra — Phase 1：分支 `feat/omp-19.5.0-backend`）

**写区纪律**：Phase 1 严禁修改 `apps/renderer/**`。所有上游差异记入 `doc/omp-19.5.0-contract-ledger.md`。

| 阶段 | 目标与交付物 | 阶段自检门禁 |
|---|---|---|
| **B0：上游 `v19.5.0` 升级与接缝对齐** | 1. 在 `omp-patch/vendor/oh-my-pi` fetch 并切换至正式标签 `v19.5.0`，记录精确 40 位 SHA。<br>2. 更新 `omp-patch/upstream.json`、`omp-patch/patches/series.json`（重置为 `studio.1`）、`bridge-server.ts` 与 `command-manifest-service.ts` 的 `UPSTREAM_COMMIT`。<br>3. 检查 `vendor/oh-my-pi/rust-toolchain.toml` 与 `package.json` 的 Bun/依赖变化并同步本地依赖。<br>4. 执行 `npm run omp:overlay:apply`，逐一解决 4 份接缝补丁冲突与 overlay 路径冲突（特别关注 `svg-source.ts`、`auto-graph/*`、`debug/debug-request`、`all-settings.ts` 废弃 `cfg*`）。<br>5. 审计上游 `v19.4.4 → v19.5.0` 变更与本文 §2 契约的每一处对接点，初始化 `doc/omp-19.5.0-contract-ledger.md`。 | `bun run check:ts`（vendor 内通过）、`npm run omp:patches:regen` 产出干净 4 份 patch |
| **B1：权威契约落地与协议镜像同步** | 1. 按 §2 在 `packages/studio-protocol/src/contracts/` 新增 `tan.ts`、`extensions-layer.ts`、`session-tree.ts`，扩展 `composer-mentions.ts`、`state.ts`、`agents-jobs.ts`、`shell-view.ts`、`conversation.ts`、`secrets.ts`、`runtime-views.ts`、`runtime-upgrade.ts`、`model-services.ts`、`accounts.ts`、`media.ts`、`process-diagnostics.ts`、`workbench.ts`、`protocol.ts`、`commands.ts`。<br>2. 在 `packages/client-contract/src/{operations,read-models,model-pricing}.ts` 暴露完整客户端语义接口与历史分支折叠字段。<br>3. 在 `packages/client/src/reducer.ts` 接入 `tan.changed` → `entities.tans` 及状态清理。<br>4. 运行 `node scripts/sync-studio-protocol.mjs` 生成镜像。<br>5. 确保新能力均未进 `FULL_PARITY_REQUIRED_CAPABILITIES`，并在 `packages/host-client-api/src/facade/runtime.ts` 补齐 `RUNTIME_VIEW_QUERIES`。 | `npm run protocol:sync:check`、`npm run check -- --only studio-protocol`、`--only client-contract`、`--only client` |
| **B2：模块一 & 二后端实现** | `@int:`/`@mcp:` 提及与 `sessionCapabilities` 投射；移除废弃设置句柄；接入 `proc://` 资源读取；作业 `latestLine` 与重定向输出流；`compaction.method`/`cold` 与 5m 缓存 TTL/`keepaliveActive`；`extensions.layers.{get,set}`；`session.move` + Desktop `pickDirectory`；`input.continueShortcuts`；Ask 流式 `askPreview` 与多处图片附件校验；`secrets.session.{list,remove}` 与跨分支占位符保活；`stepSummary`、`session.handoff.local.{prepare,commit}`、`loop.draftHold`/steer 不覆写、重试耗尽单错误 + `skippedFallbackModels`；Desktop `tray.ts` 改为仅统计 Agent。 | 定向 Runtime/Host/Desktop 单测通过 |
| **B3：模块三 & 四后端实现** | 升级 `tan-service.ts` + `tan.list/get/followUp/abort` + `tan.changed`（追问不唤醒主 Agent）；Work Tape `programChain`/`activeStep`/Eval 摘要/后台改动持久保留；子代理 `retry`/`completionPercent`/共享上下文/扩展外部代理与作业接入；`omp-agent-definitions-adapter.ts` 支持 `mcp:`/`skills`/缓存保留/闲置数/遗留作业策略；`session.tree.graph`/`compare` 与细粒度回退；`session-catalog.ts` + `facade/history.ts` 分支谱系索引；`upgrade-service.ts` 接入 `agy` 导入与项目/全局筛选及原生工具卡投影。 | 定向 Runtime/Host 单测通过 |
| **B4：模块五后端实现与目录重建** | Google AI Ultra 置顶登录/撤销/4 态/月度额度耗尽引导/挂牌价等效/搜索接地；Antigravity CLI 生图改图、Nano Banana 3、`compat.extraBody`、`fallbackImageCountBudget`；供应商更名（OpenCode Console / Umans AI）、Yolo-Auto/Inception 下线提示、无费率标 `"unknown"`、`providers.webSearchProviderChoice`、Exa `lite`/`full`；提取上游 Model Hub 价格-智能数据并运行 `npm run models:catalog:generate`；20s 卡顿 `requestStall` 投射、`turnLatency`、`/debug request`（跟随子代理/Advisor）与 `abortAndRetry`、`/perf [days]` 读取与脱敏导出、`dumpRefusals`/`usage.refreshInterval`/`predictionTimeoutMs`/`conversationTags`/`relayBrowser`。 | `npm run models:catalog:check`、全部非 Renderer 包测试通过 |
| **B5：后端阶段门禁与补丁回收** | 1. 补齐 `studio-*` Runtime 回归测试与 Host/Facade/Desktop 行为测试。<br>2. 运行 `npm run omp:patches:regen` 回收全部 overlay 与 4 份 patch。<br>3. 跑通 `npm run omp:verify:patches`、`npm run test:tooling`、`npm run check -- --only studio-host`、`--only host-client-api`、`--only desktop`。<br>4. 完善 `doc/omp-19.5.0-contract-ledger.md` 并在 `feat/omp-19.5.0-backend` 清晰提交，等待前端合入。 | `omp:verify:patches` 绿、`test:tooling` 绿、全部后端包编译与核心测试绿 |

---

### 4.2 前端 Worker 轨道（Claude Opus — 独立分支 `feat/omp-19.5.0-frontend`）

**写区纪律**：严格只修改 `apps/renderer/**` 与 `doc/omp-19.5.0-frontend-delivery.md`。严禁修改 `packages/**`、`apps/desktop/**`、`omp-patch/**`、`scripts/**`。

| 阶段 | 目标与交付物 | 阶段自检门禁 |
|---|---|---|
| **F0：单一适配缝与基础设施** | 1. 建立 `apps/renderer/src/client/runtimeExtensionTypes.ts`（完整镜像 §2 权威契约类型）与 `apps/renderer/src/client/runtimeExtensions.ts`（统一封装所有新 Query/Command/Event/Snapshot 可选字段读取、能力探测与 `< v19.5.0` 优雅降级；若检测到 `@omp-studio/studio-protocol` 已导出真实类型则直连）。<br>2. 在 `dock/types.ts`、`dock/DockContext.tsx`、`panels/registry.ts` 注册 `"request-debug"` 面板与 `tan-view:` 动态多实例面板族。<br>3. 规范规划新增 i18n 键命名空间（`zh.ts` & `en.ts` 同步维护）。 | `npm run check -- --only renderer --fast`（零错误） |
| **F1：模块一前端（能力顶栏 / 底部作业 / 托盘语义 / 设置与扩展分层）** | 1. `@mcp:` → `@int:` 更名与 `@mcp:` 软引导横幅；`@browser`/`@computer`/`@int:` 能力胶囊；升级 `AppTopbar` 槽位为 `SessionCapabilitiesBar`（紧凑聚合不抢占布局）。<br>2. 底部作业摘要行 `ConversationBackgroundJobStrip`（上限 3 条 + 展开、右键详情/取消、点击聚焦 `Background Tasks`）；`BackgroundTasksPanel` / `JobInspector` 重定向流 Pin & Follow live；`proc://` 链接识别；修正 `activityStore` / `ActivityCenter` / `Titlebar` 为**仅统计主/子 Agent**。<br>3. 清理 `settings/registry/*` 废弃项、同步默认文案；压缩分隔行方法名 + 冷态雪花/`[cold]`；`PromptCachePanel` 5m 默认 TTL + 保活热态；`CapabilitiesPage` 新增「扩展」分层开关与锁定原因说明。 | 对应组件单测 + `check:selects` + `check:motion` |
| **F2：模块二前端（草稿保护 Slash / `/move` / Ask 全面升级 / 秘密 / 本地交接与细节）** | 1. 行首 `/` 与工具栏 `/` 按钮执行命令保留草稿与附件、正文中间 `/` 不误触、Tab 补全/子命令、`commandFrecency.ts`。<br>2. Composer 目录选择器（桌面/Web 双兼容）+ `/cd` 别名；`input.continueShortcuts` 动态控制与提示。<br>3. Ask 自由文本/Other/选项备注粘贴图片芯片、视频拖入路径、流式 Ask 预览卡、长问题折叠 + `Ctrl+O`、Swipe Deck 快捷键（`↑`/`k`/`s`/`↓`）/圆点悬停跳转/折叠高亮已选/表格行自标签。<br>4. 秘密弹窗“不是秘密”按钮 + 会话秘密移除 UI 与 `/secrets rm #<n>`。<br>5. 步骤一句话摘要、`LocalHandoffDialog`（`/handoff --local`）、流式图片终尺寸与多图并排、行首 Backspace 删模式芯片、`/loop` 草稿等待/单次纠偏/Esc 暂停恢复、重试耗尽单错误卡 + 跳过备选模型列表。 | 对应组件单测通过 |
| **F3：模块三前端（`/tan` 双态卡片 / Work Tape / 子代理树与扩展外部代理）** | 1. `apps/renderer/src/tan/` 内联实时卡片（tangent 名、实时活动、报告与用量、头部展开独立追问、独立跟进卡）+ 弹出至 Dock `tan-view:` 面板（状态双向同步）。<br>2. Work Tape 多程序 Bash 标题链与展开详情、等待控制台实时步骤、Eval helper 摘要与等待阶段、后台化任务输出与文件改动截断汇总。<br>3. 子代理共享上下文折叠区；父子嵌套树 + 暗色父占位行 + 查看中子代理结束/休眠/停止时平滑退回父代理或主会话；`completionPercent` + 重试倒计时；`SubagentsPanel` & 设置页补齐 MCP/Skills/缓存保留/闲置上限/遗留作业策略。<br>4. 扩展外部代理与作业“扩展来源”徽章及缺失能力按钮置灰说明。 | 对应组件单测通过 |
| **F4：模块四前端（全功能 `RewindDialog` / 分支折叠 / `agy` 导入）** | 1. 重构 `RewindDialog` 为回退与分支对比中心（左分叉地图 + Branches 树图、`…` 折叠、`Alt+B` 切换；右细粒度选点、左右切分支、并排对比、安全恢复与撤销；`760×900` 顶部抽屉适配），`/tree` 接通。<br>2. 侧栏默认折叠单行 + 徽章原地轻展开；「历史」页默认折叠 + 完整分支树 + 键盘导航与搜索联动。<br>3. `SessionImportPanel` 新增 Antigravity CLI（`agy`）、当前项目/全部项目一键及 `Tab` 切换、目标目录选择且不触发新请求。 | 对应组件单测通过 |
| **F5：模块五前端（Google AI Ultra / 前沿图 / 5 类新图表与紧凑 JSON / 卡顿诊断、`/debug request`、`/perf`）** | 1. Google 登录置顶、4 态与额度耗尽引导、撤销授权；Antigravity 生图/改图与 Nano Banana 3、`compat.extraBody`、`fallbackImageCountBudget`；供应商改名/下线提示/“定价未知”；`providers.webSearchProviderChoice` 与 Exa `lite`/`full`。<br>2. `ModelFrontierChart` 嵌入 `ModelConfigPage`（宽常驻/窄折叠、“已分配”着色、移除旧静态标签、点击定位/分配）；`ComposerModelPicker` 仅加轻量入口按钮。<br>3. 适配 5 种新自动表格图表展示与 Preview 图鉴样本；重构 `JsonTree`（标量紧凑行、布尔 `■/□` 条+少数派汇总、超长数组索引区间折叠）。<br>4. 20s 卡顿状态条 + 内联诊断 + 3 按钮 + `F5`/`Alt+R`；消息持久化延迟/重试注记 + 用量行悬停 TTFT/耗时/请求 ID；`RequestDebugPanel` Dock + `/debug request`/`raw-sse`/`logs`；诊断中心新增 `PerfDiagnosticsPane` + `/perf [days]`；拒绝日志警示、`usage.refreshInterval` 真实轮询控制、其余新设置项。 | 对应组件单测通过 |
| **F6：双语、Preview、`marks=off`、开发 Harness 与交付清单** | 1. 为所有 5 个模块补齐逼真 Preview fixture，确保 `marks=off` 零演示徽章/提示/toast。<br>2. 补齐 `zh.ts`/`en.ts` 全部键并跑通 `i18n.test.ts` 与同页 `zh → en → zh` 状态保持回归测试。<br>3. 在 `apps/renderer/src/test/runtime-migration-harness.tsx` 新增 `?surface=195` 专属验收视图（隔离 typed client 受控真实 + `?preview=1` + `?preview=1&marks=off`），覆盖 5 大模块核心表面与 `760×900` 窄窗。<br>4. 跑通 `npm run check -- --only renderer`、`npm run check:selects`、`npm run check:motion`、Renderer Vite 生产构建。<br>5. 撰写 `doc/omp-19.5.0-frontend-delivery.md` 并清晰提交至 `feat/omp-19.5.0-frontend`。 | `check -- --only renderer` 全绿、`check:selects` 绿、`check:motion` 绿、`i18n.test.ts` 绿、Vite build 绿 |

---

### 4.3 关联调优与最终验收轨道（GPT Astra 作为 Orchestrator — Phase 2）

当用户通知 GPT Astra 前端分支 `feat/omp-19.5.0-frontend` 已交付后，Astra 执行：

| 阶段 | 动作清单 | 退出标准 |
|---|---|---|
| **I1：合入与契约去垫片（De-shimming）** | 1. 在集成分支 `feat/omp-19.5.0` 上 `git merge feat/omp-19.5.0-frontend`（验证零冲突）。<br>2. 阅读 `doc/omp-19.5.0-frontend-delivery.md` 与 `doc/omp-19.5.0-contract-ledger.md`。<br>3. 将 `apps/renderer/src/client/runtimeExtensions.ts` 与 `runtimeExtensionTypes.ts` 中的所有临时桥接转换为严格强类型直连 `@omp-studio/client` / `@omp-studio/studio-protocol` / `@omp-studio/client-contract`；逐项修正因上游 `v19.5.0` 实际字段引起的细微差异。<br>4. 同步 `apps/renderer/vendor-auto-graph.ts`、`src/graphics/vendor-primitives.d.ts`（接入上游 `v19.5.0` 5 种新自动图表），同步 `settings/registry/settingsRegistryPreview.ts` 与真实 `v19.5.0` `orderedSettings()` 元数据（移除废弃键、补齐新键）。 | `npm run check -- --fast`（全 12 包 + Desktop + Renderer 零 TS 错误） |
| **I2：前后端联调缺陷审阅与调优** | 逐项核对 PRD §7.4 全部 9 大验收场景在真实数据链（Renderer → Client → Facade → Host/Runtime）的端到端闭合：<br>- 检查 `@int:` 与 `sessionCapabilities` 实时同步<br>- 检查 `/tan` 追问不触发主 Agent、Dock 与主卡片双向同步<br>- 检查 `RewindDialog` 细粒度选点、文件恢复冲突与撤销、分支折叠<br>- 检查底部作业右键取消、`proc://` 读取、托盘仅计 Agent<br>- 检查 20s 卡顿条、`/debug request` 跟随子代理、`/perf` 采样与脱敏导出<br>- 检查旧版 `< v19.5.0` 模拟 capabilityManifest 下的全量降级无报错无白屏 | 所有联调缺陷修复并补齐真实回归测试 |
| **I3：全量源码与生产门禁** | 顺序执行（优先经 `node .tools/build-cache/run.cjs`）：<br>1. `npm run protocol:sync:check`<br>2. `npm run models:catalog:check`<br>3. `npm run check -- --production`（架构、选择器、动效、编译、核心测试、Renderer/远端 Host/Web Host/沙箱 preload）<br>4. `npm run test:tooling`（能力哈希、补丁/overlay 工具、preload 校验）<br>5. `npm run omp:patches:regen` → `npm run omp:verify:patches`（从干净 vendor 完整重放，结束后确认 vendor 工作区干净） | 5 项门禁全部 exit 0 |
| **I4：Windows x64 Canary 构建与真实 Bridge 探针** | 1. `npm run omp:overlay:apply` → 构建本机 Windows x64 `omp.exe` 与原生 `.node` addon（输出至 D 盘临时目录，绝不覆盖用户配置目录）→ 使用隔离开发密钥校验 Ed25519 签名、SHA-256、`--version`、`--smoke-test`、`probeRuntimeIdentity`。<br>2. 针对隔离真实 `omp --mode studio-host` 跑完 `v19.5.0` 专项 Bridge 探针（覆盖 `@int:` 提及、设置注册表清理与新键、`proc://` 与后台作业、`/tan` 追问不唤醒主线程、细粒度 Rewind/分支图、`agy` 导入列表、`/debug request`、`/perf`、扩展分层、优雅退出零残留）。<br>3. 清理并恢复干净 vendor。 | Canary 签名校验与全部 Bridge 探针 100% 通过、退出码 0、零残留进程 |
| **I5：Chromium GUI Harness 验收与文档归档** | 1. 对 `?surface=195`（及受影响既有 surface）执行 `受控真实 × Preview 有标记 × Preview marks=off` 矩阵验收（Playwright/Chromium）：<br>   - 每页同挂载实例执行 `zh → en → zh`，核对草稿/图片芯片/秘密芯片/表单/对话框状态不丢失且标签即时切换<br>   - `760×900` 英文窄窗核对 `scrollWidth <= innerWidth` 且主要操作无裁切<br>   - `marks=off` 核对零演示标记与演示 toast<br>   - 零 `console.error`、零 `pageerror`；结束后关闭 Chromium/Vite 进程确认零端口监听残留。<br>2. 更新 `doc/feature-index.md`（按功能域增量更新，不新建版本专节），撰写最终迁移报告 `docs/migrations/omp-19.5.0.md`（如实记录实测范围与未验证的 macOS/Linux/SSH/真实外部 OAuth 边界）。 | GUI 矩阵全绿、文档齐全、主仓状态整洁无临时文件 |

---

## 5. 关键风险与防坑清单

1. **上游 `v19.5.0` 移除旧 `cfg*` 句柄导致编译大面积报错**：
   - `feature-settings-service.ts`、`runtime-settings-service.ts`、`native-preferences-service.ts` 直接静态导入上百个上游 `cfg*`。B0 阶段第一时间用 `bun run check:ts` 扫出所有缺失导出并干净移除（同时记入 `contract-ledger.md` 便于 I1 同步清理 `settingsRegistryPreview.ts` 与 `runtimeSettingLocales.ts`）。
2. **`svg-source.ts` 覆盖冲突**：
   - 当前 `omp-patch/overlay/packages/coding-agent/src/ui/transcript/figures/svg-source.ts` 是 Studio overlay 文件。若上游 `v19.5.0` 在同路径新建了文件，`omp:verify:patches` 会直接报错拦截。B0 须第一时间检查并决定直接复用上游或转为 Seam 补丁。
3. **托盘/顶栏计数语义反直觉**：
   - 现有 `activityStore.ts` 漏计运行中子代理，却混入了 `backgroundJobCount`（普通后台 Shell）。务必同时调整 Renderer `activityStore.ts` / `useActivityCoordinator.ts` / `ActivityCenter.tsx` 与 Desktop `tray.ts`，保证“只统计主代理 + 子代理”，而普通 Shell 作业留在底部摘要行和 `Background Tasks` Dock。
4. **`FULL_PARITY_REQUIRED_CAPABILITIES` 误加新能力导致旧版 SSH 断连**：
   - 绝不向 `FULL_PARITY_REQUIRED_CAPABILITIES` 添加任何 `v19.5.0` 新能力 ID。
5. **`RUNTIME_VIEW_QUERIES` 漏登记导致新 Query 返回 `COMMAND_UNKNOWN`**：
   - 每一个新增 `RuntimeViewOperation` 必须同步加入 `packages/host-client-api/src/facade/runtime.ts` 的 `RUNTIME_VIEW_QUERIES` 集合。
6. **长 JSON 渲染与虚拟化帧成本回归**：
   - `JsonTree` 禁止同步展开海量数组子节点，必须使用区间分页折叠 + 懒展开；`streamingFrameCost.test.tsx` 与 `ConversationVirtualList` 性能门禁不可退化。
7. **Windows 环境构建与路径隔离**：
   - 所有重构建/测试尽量走 `node .tools/build-cache/run.cjs`，临时目录与 Playwright 截图只放项目盘 `tmp/`，不入库；非 Git 夹具测试注意设置 `GIT_CEILING_DIRECTORIES` 防止继承父仓 `.gitignore`。
8. **严禁伪造未实测证据**：
   - 本机 Windows x64 验收不能替代 macOS/Linux 真机、真实第三方 OAuth（含 Google AI Ultra 真实登录/额度耗尽）、真实付费生图/模型推理或真实 SSH 远端验收；必须在 `docs/migrations/omp-19.5.0.md` 诚实列明已验证与未验证边界。
