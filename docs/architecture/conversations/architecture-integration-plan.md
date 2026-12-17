# 双架构并行开发与合并交融方案

> **阅读提示**　早期双线施工顺序现已完成，后续目录与工具链的边界见[四线协作](README.md#handoff)。

- **关联文档**：
  - 响应线（Worktree R）：[`studio-responsiveness-architecture.md`](studio-responsiveness-architecture.md)（v1.2.1 · 桌面独立 Host、控制面隔离、首发幂等与崩溃恢复）
  - 内容线（Worktree C）：[`conversation-content-architecture.md`](conversation-content-architecture.md)（v3.1 · 全帧预算、字段级回读、增量内容引擎、Shiki 与富媒体）
- **使用场景**：两套架构在独立 Git Worktree 并行开发，用于约束各自施工边界、明确 4 项跨线接口约定，以及指导向 `main` 合流时的顺序与冲突裁决。

---

## 1. 四项跨线接口约定（各自施工时必须遵守）

| # | 交汇面 | 响应线（Worktree R）约定 | 内容线（Worktree C）约定 | 合并后收益 |
| --- | --- | --- | --- | --- |
| **1** | **乐观待发气泡 × 用户消息渲染** | 阶段 C 渲染首发待发气泡时，**不另写独立纯文本气泡**，直接挂载 `UserMessageBody` / `UserContentView`（`user-message` 策略）并仅在其外围挂进度与取消槽。 | `UserContentView` 与 `UserMessageBody` 保持兼容 `ComposerDoc` / `RichText` 与 `[图N]` 身份，预留轻量状态/动作槽位，不强耦合持久化 `itemId`。 | 草稿 → 乐观待发气泡 → 失败退回 → 落盘历史气泡 100% 像素一致、零闪跳、图片身份贯通。 |
| **2** | **控制面隔离 × 大流量分页/回读** | 阶段 B 建立单管道/双通道流控时，将 `session.transcript.readPage` 与 `session.transcript.readBlock` 归入**大流量数据面**（受字节预算与分块限流，永远让路取消/审批/停止控制槽）。 | Phase 2 的 `readBlock` 遵循分片编码预算（≤512 KiB/片）并支持请求取消，不把大流量读塞进控制优先队列。 | 展开几 MB 工具输出时，取消按钮与审批弹窗依然 ≤100 ms 响应，不触发 `RemotePeer` 32 MiB 写满断管。 |
| **3** | **独立 Host 崩溃重连 × `DeferredContentRef` 失效** | 阶段 C 五步恢复在独立 Host 重建或 `authorityEpoch` 变更时发出数据源重置信号，且仅对未决投递会话限流。 | Phase 2 将 `authorityEpoch` 变更与 Host 重连纳入 `DeferredContentRef` 失效触发器；正在展开/独立看窗的大块静默走 `relocate` 重定位续读（版本未变则无缝续上，版本变更自动从 0 重读）。 | 后台 Host 重启时，正在翻看大块全文的窗口不报错、不丢失阅读状态。 |
| **4** | **压测与可观测性联调** | 阶段 A–C 引入 Chromium `long-animation-frame`（LoAF）与窗口 `WM_NULL` 探测。 | Phase 0 扩充 `perf:streaming` 补齐 `message.completed` 收尾帧与非跟底锚定漂移门禁。 | 合龙后共用一次高压联调：流式渲染重 Markdown 期间点新建/取消/切页，同步验收 LoAF ≤100 ms、收尾 p95 ≤32 ms、锚定漂移 ≤2 px。 |

---

## 2. 推荐并行波次与向 `main` 合并顺序

核心原则：**前两波零文件冲突并行；涉及 Runtime Overlay 协议（`studio.N`）与 `conversationStore.ts` 的重度改动严格串行合入 `main`**。

```mermaid
flowchart LR
  subgraph W1["Wave 1 · 并行（0 冲突）"]
    R_A["响应线 · 阶段 A<br/>独立 Host / Main 零 spawn / 首页用量评测"]
    C_01["内容线 · Phase 0 + Phase 1<br/>PlanEditor 基线 / 路径探测 / 外链图 / 表格池"]
  end

  subgraph W2["Wave 2 · 并行（近 0 冲突）"]
    R_B["响应线 · 阶段 B<br/>启动执行层 / 控制与数据面隔离 / 取消裁决"]
    C_34["内容线 · Phase 3 + Phase 4 (纯 Renderer)<br/>增量引擎 / UserContentView / Shiki / 统一看图"]
  end

  subgraph W3["Wave 3 · 串行合龙 main（防 Overlay 撞车）"]
    M1["1. 合入内容线 Phase 2<br/>(readBlock + studio.N + 接入阶段 B 限流)"]
    M2["2. Rebase 并合入响应线阶段 C<br/>(turn.submit v3 + studio.N+1 + 复用 UserContentView)"]
    M3["3. 合入内容线 Phase 5<br/>(视觉精修 / 全场景复核 / 清理旧代码)"]
    M1 --> M2 --> M3
  end

  R_A --> R_B --> M1
  C_01 --> C_34 --> M1
```

> **为什么内容线在 Wave 2 先做 Phase 3 + Phase 4？**
> Phase 3（增量解析、CJK、公式、`UserContentView`、`policy.ts`）与 Phase 4（Shiki Worker、统一看图）**100% 在 `apps/renderer/src/` 内完成**，仅让 `TruncatedBlockBar` 暂时兼容旧 `truncated` 字段即可独立跑通；与桌面/Host 层的响应线阶段 B 几乎零交集，且能提前把 `UserContentView` 交付给响应线阶段 C 直接复用。

---

## 3. 共享热点文件合并裁决表

合并到 `main` 时，只有以下共享文件可能产生冲突，按表裁决：

| 共享文件 | 响应线改动归属 | 内容线改动归属 | 合并规则 |
| --- | --- | --- | --- |
| `packages/studio-protocol/src/contracts/commands.ts`<br>`packages/client-contract/src/operations.ts` | `turn.submit` v3（`clientSubmissionId`）、取消/核对契约 | `session.transcript.readBlock`（`ref+version` / `relocate`）与 `ContentOmissions` | 均为独立新增操作/字段，并集保留后重跑 `npm run protocol:sync`。 |
| `omp-patch/overlay/.../studio/{bridge-capabilities,bridge-dispatcher,bridge-server}.ts` | 声明并分发 `turn.submit` v3 与取消/核对 | 声明并分发 `session.transcript.readBlock` | **绝不双边同时 regen 补丁**；先合内容线 Phase 2 并完成 `omp:patches:regen` + `studio.N`，响应线阶段 C rebase 后再合入并递增 `studio.N+1`。 |
| `packages/host-client-api/src/facade/history.ts`<br>`apps/desktop/src/host-composition.ts` | 独立 Host 装配、断连重连 Context 重建、阶段 B 通道限流装配 | `readBlock` 能力协商与离线 `SessionArchiveReader` 回退路由 | 保持 `readBlock` 走阶段 B 限流数据通道；断连时由 Host 触发 `relocate` 重签发，不跨源复用令牌。 |
| `apps/renderer/src/conversation/conversationStore.ts` | 废弃按序匹配，按 `clientSubmissionId` → `itemId` 关联提交与未决态 | 接入共享 `ExpandedBlocksCache`、`contentCursor` 单消息内合并与三态 `omissions` | 两类职责正交：保留 `clientSubmissionId` 精确匹配 + `contentCursor` 原地合并，确认单消息结构续读不误触 `itemId` 去重。 |
| `apps/renderer/src/conversation/UserMessageBody.tsx` | 气泡外围挂待发进度、取消按钮与失败恢复操作条 | 内部委托 `UserContentView` 统一渲染 Markdown + 胶囊混排与划词复制 | 外壳动作条取响应线，正文渲染取内容线，禁止保留双套气泡正文实现。 |
| `apps/renderer/src/workbench/WorkbenchCanvas.tsx` | 新建草稿隔离、乐观气泡插入、取消/失败恢复与切页保持队列 | 提供 `InternalResourceRouter`、大块只读查看器入口 | 均为独立 Context / 区域装配，合并时按功能域分段保留。 |
| `scripts/architecture.test.mjs` | Main 零业务 `spawn` 白名单守护 | `@omp-vendor/*` 别名与校验归属守护 | 规则列表取并集。 |

---

## 4. 合并验收清单（每次 Wave 3 合龙后执行）

1. **协议与补丁一致性**（合入 Overlay 后必跑）：
   ```powershell
   node .tools/build-cache/run.cjs npm run protocol:sync:check
   node .tools/build-cache/run.cjs npm run test:tooling
   node .tools/build-cache/run.cjs npm run omp:verify:patches
   ```
   确认 `omp-patch/vendor/oh-my-pi` 工作区干净，能力列表哈希通过。
2. **全量核心构建与生产校验**：
   ```powershell
   node .tools/build-cache/run.cjs npm run check -- --production
   ```
3. **跨线联合回归场景（必须实测）**：
   - **场景 A（气泡一致性）**：发送含 Markdown 代码块 + `[图1]` 的首发消息，确认乐观待发气泡与落盘后气泡样式零闪跳，失败退回草稿时图片与正文完好。
   - **场景 B（大块不堵取消）**：连续翻看/展开多片大工具输出期间，同时触发新会话准备期「取消」与「审批」，确认控制动作 ≤100 ms 响应且无管道断开。
   - **场景 C（Host 重启续读）**：在独立窗口展开大块内容中途模拟独立 Host 崩溃重连，确认重连后自动 `relocate` 续读且不阻塞其他正常会话。
   - **场景 D（性能双门禁）**：同时跑通 `npm run perf:streaming`（含 `message.completed` 收尾与锚定漂移）与响应线 `LoAF` / `WM_NULL` 探测，并完成亮/暗双主题 `zh → en → zh` 切换。
