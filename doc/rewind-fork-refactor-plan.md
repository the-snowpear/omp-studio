# 对话「回退」与「分叉」全链路重构计划

> **状态**：已确认设计并落盘，供编排器（Orchestrator）按阶段分派执行。  
> **视觉与交互参考稿**：[`doc/rewind-fork-visual-spec.html`](rewind-fork-visual-spec.html)（含浅/深双主题、中/英双语、单窗/多窗 MDI 态、流式态及全量弹窗与交互演示）。

---

## 1. 背景与现状缺陷诊断

对当前用户消息气泡下方的「恢复（回退）」与「新会话（分叉）」从 Renderer → Client → Host → Desktop → Runtime Overlay → 上游 OMP `AgentSession` 的全链路调研暴露出以下结构性缺陷：

### 1.1 「回退 / 恢复」（`undo` → `session.tree.navigate`）
1. **回退后旧消息复活**：`WorkbenchCanvas.tsx` 执行 `convoRef.current.reload()` → `RuntimeSessionController.openConversation()` 拉取截断后的新 transcript `page`，但未清空 `packages/studio-host/src/conversation-events.ts` 中的 `ConversationEventFanout.#replay`；`ConversationStore.hydrate()` 将残留的上一轮 `message.completed` 事件重新追加回时间线。
2. **回退未落盘**：上游 `SessionManager.branch()` / `resetLeaf()` 只改内存 `#leafId`；`tree-service.ts` 仅在 Time Travel（`exactLeaf || restoreRoot`）时写入持久标记，普通气泡回退未持久化，切会话或重启即丢失。
3. **投影与计量不同步**：`bridge-dispatcher.ts` 的 `#mutatesContextInPlace()` 漏掉 `session.tree.navigate`，导致 Context/Token 面板显示过期数；`ConversationLiveProjector` 未在同会话分支跳转时重置 `#lastItemId` 与 `#retainedToolResults`。
4. **分支无入口**：确认框承诺「仍可从会话树找回」，但 Renderer 从未调用 `session.tree.get`，无任何内联分支切换或撤销回退能力。
5. **无法回退代码修改**：只动对话树，不感知本轮文件变更。

### 1.2 「分叉 / 新会话」（`branch` → `session.tree.branch`）
1. **流式分叉实际强杀原会话**：`WorkbenchCanvas.tsx` 放开流式分叉，但 `tree-service.ts` 走 `withStudioSessionTransition` 先 `session.abort()` 终止原回合，再原地篡改 Worker 的 `sessionId`（`rebindResidentIdentity` 把原会话踢出 `residents`）。
2. **切到新会话后回填草稿被清空**：`AppShell.tsx` 的 `selectBranchedSession` 先 `adoptDraftSession` 改 `selectedSessionId` 触发消费 `pendingComposerFillRef`，随后 `history.list` 返回后 `onSelectThread` 改 `selectedThreadId / viewIdentity`，再次触发 `WorkbenchCanvas.tsx` 清理草稿的 effect 将刚填入的内容抹为空。
3. **第一条消息分叉必错位**：`parentId === null` 生成 0 消息空文件被 `history.list` 过滤，`selectBranchedSession` 返回 `false` 使 UI 卡在旧 `selectedHistoryId` 而 Worker 已切空会话；且 `history.list` 未传 `workspaceId`，多工作区下易查丢。
4. **语义混乱**：气泡分叉（删当前消息回填输入框）、顶栏 Fork（整会话克隆）、`/fork`、`/branch` 概念打架；上游本身明确区分 `branch(userId)`（消息前改写）与 `fork(entryId)`（保留到此消息及工具结果）。

### 1.3 共用硬伤
- 上游 `navigateTree()` / `branch()` 已返回 `editorRichText` / `selectedRichText`，但 overlay `tree-service.ts`、协议 `SessionTreeCommandOutcome` 和前端跨会话回填全部丢弃 `richText` 与 `image/svg+xml`，导致 `@文件`、`/skill:`、Secret 锁芯片、粘贴块、GitHub/会话引用损坏。
- `userMessageThumbs.ts` 的 IndexedDB 缩略图按 `(sessionId, itemId)` 存储，分叉后未迁移到新 `sessionId`。

---

## 2. 已确认的产品与交互规范

### 2.1 四类正交能力定位

| 入口 | 图标 / 名称 | 精确语义 | 对原会话的影响 | 对工作区文件的影响 |
|---|---|---|---|---|
| **用户气泡 · 回退** | `undo` / 回退 | 同会话回退到该用户消息**之前**（`leaf = target.parentId`），原消息（含完整胶囊、图片）回到输入框；原后续回合保留为兄弟分支。 | 原地切分支并落盘；流式/压缩中禁用并说明原因；完成后弹出含「撤销」按钮的 Toast。 | **独立于 Time Travel**。弹窗基于 OMP 原生 `ChangeJournal` 展示自该消息起的文件修改，用户选择 **「仅回退对话」** 或 **「回退对话并恢复代码修改」**（可逐文件勾选、外部修改冲突保护）。 |
| **用户气泡 · 分叉** | `branch` / 分叉新会话 | **弹窗确认**后**旁路克隆**新会话，保留到该用户消息**之前**的上下文，原消息（含完整胶囊、图片）回到新会话输入框。 | **原会话与流式输出零打断**，原 Worker 身份不变。 | 不改动工作区文件（复制前置会话记录与必要 artifacts，隔离新会话的 `ChangeJournal`）。 |
| **助手回复 · 分叉** | `branch` / 从此回复分叉 | **弹窗确认**后**旁路克隆**新会话，保留从根到**该助手回复末尾（自动延伸包含该轮全部已落盘工具结果）**的上下文，新会话以空白输入框继续。 | **原会话与流式输出零打断**。流式中的尾条未落盘回复暂禁用，历史已完成回复随时可用。 | 不改动工作区文件。 |
| **消息内联分支切换** | `< 1 / 2 >` | 同一逻辑父节点下有 ≥ 2 个可见内容分支时自动出现。点击 `<` / `>` 在兄弟分支间切换，自动落到目标兄弟子树的最新活跃叶节点。 | 仅切换活跃分支并落盘，不回填输入框。 | **永不自动改写磁盘文件**。 |

- **顶栏「Fork 当前对话」与 `/fork`**：统一复用非破坏性旁路克隆（`mode: "head"`），同样走确认弹窗（流式时不打断原会话，自动对未完成 toolCall 封口）。
- **斜杠命令对齐**：`/fork` 触发整会话非破坏性分叉弹窗；`/rewind` 触发最近一条用户消息的回退弹窗；`/branch` 明确提示点击消息下方的分叉按钮（或打开最近一条用户消息的分叉弹窗）。

### 2.2 弹窗与反馈规范（与 `doc/rewind-fork-visual-spec.html` 保持一致）

所有弹窗复用 Studio 既有模态风格（`.create-project-modal` + `.project-removal-option` 单选卡片 + `.ui-callout` 提示块 + `styles/tokens.css` / `styles/motion.css`）：

1. **回退弹窗（`RewindDialog`）**：
   - 打开时异步请求只读 `session.rewind.preview`（轻量骨架占位，通常 <20ms 返回）。
   - **有追踪到的文件修改时**：提供双单选卡片：
     - **回退对话并恢复代码修改**：展开可勾选文件列表，每行显示复选框、动作标签（`恢复内容` / `删除新建` / `恢复已删`）、工作区相对路径、`+N -M` 行数统计。
       - 磁盘内容与本会话最后写入不一致时，标记琥珀色「已外部修改」徽章并**默认取消勾选**，防静默覆盖手工代码。
       - 二进制 / >8 MiB / 历史断裂项列为不可自动回滚并说明原因。
       - 丢弃区间含未追踪外部 Shell 执行时，底部以 `Callout` 诚实提示「仅恢复 Agent 追踪到的文件改动；外部命令（如 `npm install`、`git`、数据库写入）产生的副作用需手动处理」。
     - **仅回退对话**：保留工作区文件现状。
   - **无文件修改时**：简洁单步确认，说明仅回退对话且原分支可通过 `< 1/2 >` 找回。
   - **回退后反馈**：弹出带 **`撤销`** 按钮的 Toast（`session.rewind.undo` 一键还原对话分支与文件）。
   - **回退到根（0 可见消息）**：对话区顶部展示紧凑根分支条（`当前处于对话起点 · 已有 N 个历史分支 [切换回原分支]`）。
2. **分叉弹窗（`ForkDialog` — 单窗与多窗均弹窗）**：
   - 覆盖三种分叉来源：`user-before`（用户消息前改写分叉）、`assistant-after`（保留到此回复分叉）、`session-head`（顶栏 / `/fork` 整会话分叉）。
   - 明确说明：截断位置、是否将原消息放回新会话输入框、以及「原会话保留且不受打断」（若原会话正在流式输出，显示一条轻量状态提示确认正在进行的输出会继续在原会话运行）。
   - **单窗模式**：直接显示 `取消` / `确认分叉` 按钮，确认后切换到新会话并弹出含 **`返回原会话`** 按钮的 Toast。
   - **多窗（MDI）模式**：弹窗内额外显示 **打开方式** 单选卡片：**「在新窗口打开」**（默认推荐，原窗口继续可见与运行） / **「在当前窗口切换」**，并记住用户本地偏好（localStorage）。

---

## 3. 全链路架构与协议设计

### 3.1 独立代码回退引擎（Runtime Overlay）

完全独立于 Time Travel，构建在 OMP 原生始终开启的 `ChangeJournal`（`<artifacts>/changes.jsonl` + `<artifacts>/blobs/`）之上，并驻留在 Runtime Overlay，因此**本地（Win/macOS/Linux）、WSL 与 SSH 工作区天然全覆盖**。

#### 3.1.1 上游最小接缝（`scripts/omp-seam.mjs`）
- 将 `packages/coding-agent/src/commit/selective/journal.ts` 加入 `SEAM_GROUPS` 的 `0003-studio-modes-and-pause.patch`（同目录 `draft.ts` / `apply.ts` / `prelude-definition.ts` 已在该组）。
- `ChangeRecord` 与 `ChangeInput` 增加可选字段 `turnEntryId?: string`（完全向后兼容旧 `changes.jsonl`）。
- 在 `packages/coding-agent/src/sdk.ts`（已在 `0004` 组）的 `recordFileChange` 中，自动查找当前活跃分支上最近一条 user request 的 `entry.id` 作为 `turnEntryId` 传入 `journal.recordChange(...)`。
- 如需供 overlay 复用，在 `packages/coding-agent/src/session/session-manager.ts`（已在 `0002` 组）暴露只读/旁路写新分叉文件的静态或实例辅助方法（不改变当前 `SessionManager` 实例状态）。

#### 3.1.2 新建 `omp-patch/overlay/packages/coding-agent/src/studio/services/rewind-service.ts`

1. **瞬时只读查询 `session.rewind.preview`**（注册到 `runtime-views` 瞬时通道，不入账本）：
   - 输入：`{ targetId: string }`
   - 逻辑：
     - 校验 `targetId` 在当前活跃分支上且为 user request entry；计算 `droppedTurns`、`droppedMessages`、`previousLeafId`、`newLeafId`（`target.parentId`）以及被丢弃区间内全部 `droppedTurnIds`。
     - 读取 `ChangeJournal.at(artifactsDir)`；优先按 `turnEntryId ∈ droppedTurnIds` 过滤，对无 `turnEntryId` 的历史旧记录回退按 `[targetTimestamp, leafTimestamp]` 匹配并标记 `approximate: true`。
     - 按路径重放 `journal.snapshots(records)`，取区间内首次写入前的 `before` 为 `restoreContent`，末次写入后的 `after` 为 `expectedAfter`。
     - **安全校验**（必须留在执行服务内，不可省）：规范化路径、禁止 NUL / `.git`、`realpath` 校验父目录链严格落在 `workspaceRoot` 内、拒绝符号链接逃逸。
     - 读当前磁盘内容分类：
       - `clean`（`disk === expectedAfter` 且 `disk !== restoreContent`）：默认勾选，计算 `+added / -removed`；
       - `conflict`（`disk !== expectedAfter` 且 `disk !== restoreContent`）：标记外部已修改，默认不勾选；
       - `already_reverted`（`disk === restoreContent`）：无需写入；
       - `unrevertible`（`edit === undefined` 二进制/超大文件或回放失败）：标明原因不可勾选。
     - 扫描被丢弃回合的工具结果，检测是否存在未追踪外部 Shell 执行，输出 `hasUntrackedShellCommands`。
     - 缓存短期内存 `previewToken`（记录 `sessionId`、`targetId`、`leafId` 与各路径当前磁盘哈希）。
2. **命令 `session.rewind.execute`**：
   - 输入：`{ targetId: string; restoreFiles: boolean; selectedPaths?: readonly string[]; previewToken?: string; allowStaleOverwrite?: boolean }`
   - 守卫：流式或压缩中拒绝（`BUSY_STREAMING` / `BUSY_COMPACTING`）。
   - 执行顺序：
     1. 若 `restoreFiles && selectedPaths.length > 0`：复核路径安全性与 `previewToken` 磁盘哈希（失配且未授权则报 `REWIND_CONFLICT`）；先将待改/待删文件的当前磁盘内容存入 `<artifacts>/rewind-undo/<rewindId>.json`（大内容复用 gzip blob）；逐文件原子写（临时文件 + `rename`）或安全删除（`lstat` 复核普通文件非链接/目录）；任一步失败立刻按 undo 快照回滚并报错。
     2. 调用 `session.navigateTree(targetId, { allowAskReopen: false, requireIdle: true })`。
     3. 统一持久化 `activeLeafId`、刷新 telemetry、重置 `ConversationLiveProjector`。
     4. 返回 `{ rewindId, previousLeafId, newLeafId, editorText?, editorRichText?, editorImages?, fileRevert? }`。
3. **命令 `session.rewind.undo`**：
   - 输入：`{ rewindId: string; restoreFiles?: boolean }`
   - 读取 `<artifacts>/rewind-undo/<rewindId>.json`：先精确导航回 `previousLeafId`（`exactLeaf: true`）并持久化；若原回退改过文件且 `restoreFiles !== false`，按快照恢复磁盘文件（含安全与冲突检查）。每个会话保留最近 10 条 undo 记录，超额自动清理。

### 3.2 会话树持久化、Host 回放围栏与内联 `< 1 / 2 >` 分支导航

1. **持久化 `activeLeafId`**（`tree-service.ts`）：
   - 任何 `navigateTree`（气泡回退、`< 1/2 >` 分支切换、undo、Time Travel）成功后，统一追加 off-branch 指针 entry（如 `customType: "studio-active-leaf"` 且携带 `activeLeafId: newLeafId`）并 `flush()`。
   - 上游 `resolveSessionLeafId`（`session-entries.ts:514-536`）与 Host `session-archive-reader.ts:1427-1464` 已原生识别 `activeLeafId`，既支持 `null` 根节点持久化，又不会在会话树里产生虚假子节点。
2. **根治回退消息诈尸**：
   - Runtime `ConversationLiveProjector` 新增 `resetBranch(leafId: string | null)`，清空 `#openMessages` / `#completedMessageIds` / `#completedToolIds` / `#retainedToolResults` / `#toolOwners` / `#pending`，同步 `#lastItemId = leafId`。
   - `bridge-dispatcher.ts` `#mutatesContextInPlace()` 加入 `session.tree.navigate`、`session.rewind.execute`、`session.rewind.undo`，触发 `projector.refreshTelemetry()` 与 `mainConversation.resetBranch(...)`。
   - Host `packages/studio-host/src/conversation-events.ts` 新增 `resetSession(sessionId: string)` 清空 `#replay` 与 `#evictedTurns`；`RuntimeSessionController` 暴露 `resetConversationReplay(sessionId)`；Desktop `session-commands.ts` 在上述操作完成回执落地时调用，确保随后的 `conversation.open` 不再重放被回退回合的旧事件。
3. **`branchNav` 与 `rootBranchNav` 投影**（Runtime `session-transcript-service.ts` 与 Host `session-archive-reader.ts` 保持完全一致的纯函数逻辑）：
   - `packages/studio-protocol/src/contracts/conversation.ts` 扩展：
     - `ConversationMessageItem.branchNav?: { readonly index: number; readonly total: number; readonly siblingLeaves: readonly string[] }`（仅 `total >= 2` 时下发）
     - `ConversationTranscriptPage.rootBranchNav?: { readonly total: number; readonly latestLeafId: string }`（仅当前活跃分支为空但会话存在 ≥ 1 条历史内容分支时下发）
   - 分支计算规则：跳过纯元数据 entry（`custom`、`label`、`model_usage`、`studio-active-leaf` 等），按有效内容父节点聚合兄弟分支；每个兄弟分支解析到其子树中**最新活跃（最大时间戳）的内容叶节点**，点击 `<` / `>` 走 `session.tree.navigate({ targetId: leafId, exactLeaf: true })`，绝不动磁盘文件。

### 3.3 非破坏性旁路分叉引擎

1. **Runtime `services/fork-service.ts` 重写**：
   - 扩展 `session.fork` 参数：
     ```ts
     {
       kind: "session.fork";
       mode?: "head" | "before-user" | "after-entry"; // 默认 "head"
       targetId?: string; // before-user / after-entry 必填
     }
     ```
   - 返回值（`SessionForkOutcome`）：
     ```ts
     {
       forked: true;
       sourceSessionId: string;
       newSessionId: string;
       mode: "head" | "before-user" | "after-entry";
       hasMessages: boolean;
       title?: string;
       editorText?: string;
       editorRichText?: readonly RichTextPart[];
       editorImages?: readonly PromptImageInput[];
     }
     ```
   - **绝不调用 `withStudioSessionTransition` / `session.abort()`，绝不修改当前 `sessionManager` 实例的身份或状态**。
   - 三种模式：
     - `before-user`：截取 `getBranch(target.parentId)`（若为 `null` 则仅写头与当前模型/思考/采样元数据），提取 `editorText`、`editorRichText`（经 `publicRichText`）、`editorImages`（含 `image/svg+xml`）。
     - `after-entry`：调用 `#resolveForkLeaf(targetId)` 延伸覆盖该轮全部已落盘 `toolResult`；若截断点处于未完成 toolCall 批次，复用 `repairForkedInterruptedTail` 逻辑安全封口。
     - `head`：截取当前活跃分支并按需对流式尾巴安全封口。
   - 原子写新 `.jsonl`（写临时文件再 `rename`），复制所需 session artifacts（`local://`、spills），**但隔离 `changes.jsonl` / `rewind-undo/`**，防止新分叉会话误回滚分叉前的旧文件。
   - 保留 `session.tree.branch` 协议兼容（内部委托给 `fork({ mode: "before-user", targetId })` 并保持字段兼容，或由新版客户端统一走 `session.fork`）。
2. **Host / Desktop 零 Worker 劫持**：
   - `session-commands.ts` 不再对 `session.fork` 触发 `synchronizeSessionIdentity` / `rebindResidentIdentity`（原 Worker 的 `sessionId` 不变，继续留在 `residents` 正常流式运行）。
   - 返回 `{ snapshot: latest, ...forkResult }`，避免调用方仅收到裸 `OperatorStateSnapshot`。
3. **Renderer 稳定切换与草稿/缩略图交接**：
   - 废除 `WorkbenchCanvas.tsx` 的 `pendingComposerFillRef`。
   - 拿到 `newSessionId` 后：
     1. 若有 `editorText` / `editorRichText` / `editorImages`，先将其构造为 `ComposerSnapshot`（优先 `snapshotFromRichText`）写入 `draftStore` 中 `newSessionId` 对应的草稿槽；
     2. 调用 `userMessageThumbs.copySession(sourceSessionId, newSessionId, keptItemIds)` 迁移保留消息的缩略图；
     3. 带显式 `workspaceId` 刷新对应项目的侧栏历史；
     4. 打开新会话：
        - 单窗模式：切换到 `newSessionId`（若 `hasMessages === false`，登记为已绑定 `sessionId` 的 `provisionalThread` 打开，不再因 `history.list` 过滤空会话而失败）；
        - 多窗 MDI 模式：按弹窗所选去向调用 `mdi.store.open(ref, openMode === "new-window" ? "float" : "current", ...)`；
     5. 弹出带 **`返回原会话`** 动作的 Toast。

### 3.4 RichText 全链路保真
- Overlay 统一通过 `publicRichText` 导出 `editorRichText`，`EDITOR_IMAGE_MIME` 补齐 `image/svg+xml`。
- `packages/studio-protocol` & `packages/client-contract` 的 `SessionTreeCommandOutcome` / `SessionRewindOutcome` / `SessionForkOutcome` 补齐 `editorRichText?: readonly RichTextPart[]`。
- Renderer 统一使用 `snapshotFromRichText` 还原草稿，完整保留 `@file`、`/skill:`、`$$SEC$$` 锁芯片、大段粘贴块、GitHub/会话引用与图片附件。

### 3.5 旧版 Runtime 兼容策略
- 通过 capability manifest 声明新能力：`session.rewind`、`session.fork.nonDestructive`。
- 面对未升级的旧 Runtime：回退降级走既有 `session.tree.navigate`（界面隐藏代码恢复选项并提示需升级 Runtime）；分叉降级走既有 `session.tree.branch` / `session.fork`（流式期间给出明确提示），绝不向旧端发送不支持的字段。

---

## 4. 并行化实施与任务编排（Orchestrator DAG）

为便于编排器分配多 Worker 并行推进且零文件冲突，将实施拆分为 **5 个阶段、可清晰切分文件所有权的工作包**：

```mermaid
flowchart LR
    P1["Phase 1: 协议契约 + 底层一致性底座\n(studio-protocol / client-contract / client / sync)"]
    P2A["Phase 2A: Runtime Seam + RewindService\n(omp-patch/vendor + overlay rewind/tree/projector)"]
    P2B["Phase 2B: Runtime 非破坏性 ForkService\n(overlay fork-service + transcript branchNav)"]
    P2C["Phase 2C: Host & Desktop 适配\n(studio-host + host-client-api + desktop)"]
    P3["Phase 3: Renderer UI + 预览 + i18n\n(apps/renderer)"]
    P4["Phase 4: 集成联调 + 全量门禁验收 + 索引更新"]

    P1 --> P2A
    P1 --> P2B
    P1 --> P2C
    P2A --> P3
    P2B --> P3
    P2C --> P3
    P3 --> P4
```

> **文件所有权隔离说明**：`P1` 先落地所有共享契约类型并运行 `node scripts/sync-studio-protocol.mjs`，随后 `P2A`、`P2B`、`P2C` 分别只修改各自目录（注意 `P2A` 与 `P2B` 若同时改 `bridge-protocol.ts` / `bridge-dispatcher.ts` / `bridge-capabilities.ts`，建议由同一个 Runtime Worker 顺序完成 `P2A → P2B`，与 `P2C` Host/Desktop Worker 以及 `P3` Renderer 骨架/预览 Worker 并行！）。

### 推荐 Worker 切分方案（3 个核心并行线）

1. **Step 0（Coordinator / Contract Worker，串行前置）**：
   - 更新 `packages/studio-protocol/src/contracts/{commands,conversation,runtime-views,manifests}.ts`、`packages/client-contract/src/operations.ts`、`packages/client/src/reducer.ts`。
   - 运行 `node scripts/sync-studio-protocol.mjs` 同步 overlay `generated/`。
   - 跑 `node .tools/build-cache/run.cjs npm run check -- --fast` 验证类型基线。

2. **并行线 W1（Runtime Overlay & Seam Worker）**：
   - 先执行 `npm run omp:overlay:apply` 确保 vendor 工作区已应用现有补丁。
   - 在 vendor 中改动 `journal.ts`（同步登记进 `scripts/omp-seam.mjs` 组 `0003`）、`sdk.ts`、`session-manager.ts`。
   - 在 overlay 中实现：
     - `services/rewind-service.ts`（`preview` / `execute` / `undo`）
     - `services/fork-service.ts`（旁路非破坏性 `head` / `before-user` / `after-entry`）
     - `services/tree-service.ts`（统一持久化 `activeLeafId`、`editorRichText`、`image/svg+xml`）
     - `services/session-transcript-service.ts`（`branchNav` / `rootBranchNav`）
     - `services/conversation-live-projector.ts`（`resetBranch`）
     - `bridge-protocol.ts`、`bridge-dispatcher.ts`、`bridge-capabilities.ts`、`command-arbiter.ts`、`host/runtime-services.ts`、`services/runtime-view-service.ts`
   - 编写 Runtime 测试：`studio-rewind-service.test.ts`、`studio-fork-service.test.ts`、`studio-tree-branch-nav.test.ts`。
   - 执行 `npm run omp:patches:regen` 回收 overlay 与接缝补丁并递增 `studio.N`（确认 `omp:verify:patches` 与 `runtime:verify-source` 通过）。

3. **并行线 W2（Host & Desktop Worker）**：
   - 修改 `packages/studio-host/src/conversation-events.ts`（`resetSession`）、`runtime-session-controller.ts`（`resetConversationReplay`）、`session-archive-reader.ts`（冷历史 `branchNav` / `rootBranchNav` 计算及 off-branch `studio-active-leaf` 兼容）。
   - 修改 `packages/host-client-api/src/facade/runtime.ts`（注册 `session.rewind.preview` 到 `RUNTIME_VIEW_QUERIES`）。
   - 修改 `apps/desktop/src/session-commands.ts`（透传 `session.fork` / `session.rewind.*` 结果、不再对非破坏性分叉重绑 Worker、在树跳转/回退回执完成后调用 `resetConversationReplay`）。
   - 补充测试：`conversation-events` 回放清理单测、`session-archive-reader` 冷历史 `branchNav` 单测、`session-commands` 行为测试。

4. **并行线 W3（Renderer UI & Preview & i18n Worker）**：
   - 对照 [`doc/rewind-fork-visual-spec.html`](rewind-fork-visual-spec.html) 实现：
     - `conversation/RewindDialog.tsx`（回退预览 + 文件勾选 + 外部冲突警示 + 未追踪 Shell Callout + 仅对话/对话+代码单选）
     - `conversation/ForkDialog.tsx`（单窗 & 多窗 MDI 分叉确认弹窗，支持 `user-before` / `assistant-after` / `session-head`、流式继续提示、MDI 打开方式单选及偏好记忆）
     - `conversation/BranchNavPill.tsx`（内联 `< 1 / 2 >` 切换器 + 根分支提示条）
     - `conversation/ConversationItemView.tsx`、`ConvoTranscript.tsx`、`ConversationPane.tsx`、`conversationViewModel.ts`、`conversationStore.ts`、`userMessageRestore.ts`、`userMessageThumbs.ts`（`copySession`）
     - `workbench/WorkbenchCanvas.tsx`、`workbench/AppShell.tsx`（移除 `pendingComposerFillRef`，预写 `draftStore`，支持 0 消息分叉与 MDI 打开、Undo Toast / Return-to-source Toast）
     - `composer/commands.ts`（对齐 `/fork`、`/branch`、`/rewind`）
     - `i18n/locales/{zh,en}.ts`（完整中英文，确保已挂载页面 `zh → en → zh` 热切）
     - `preview/{conversationFixtures,conversationScenarios}.ts`（预览模式内存树、演示文件变更含冲突样例、遵守 `marks === false`）
   - 严格遵守 `scripts/check-renderer-motion.mjs`（只用 `tokens.css` 与 `motion.css` 的 token/配方，零字面时长/裸曲线）和 `scripts/check-renderer-selects.mjs`。
   - 编写 Renderer 行为测试（覆盖 RewindDialog 冲突勾选、ForkDialog 单/多窗路由、`< 1/2 >` 分支切换、RichText 回填不被二次 effect 清空、`i18n.test.ts`）。

5. **Step Final（集成验证与收尾）**：
   - 更新 `doc/feature-index.md`。
   - 运行完整验证门禁（经 `node .tools/build-cache/run.cjs`）：
     - `npm run omp:verify:patches`
     - `npm run runtime:verify-source`
     - `npm run check -- --only studio-host`
     - `npm run check -- --only renderer`
     - `npm run check -- --production`
     - `npm run test:tooling`（因触碰协议能力清单与 `studio.N`）
   - 在真实与预览模式下核验浅/深主题与同页 `zh → en → zh` 热切。

---

## 5. 关键风险与防护清单

- **路径安全**：`StudioRewindService` 写入/删除前必须校验 canonical path 在工作区根内、拒绝 `.git`、拒绝 NUL、拒绝删除符号链接或目录。
- **并发与 TOCTOU**：`previewToken` 校验磁盘哈希，文件写入前必落盘 undo 快照，中途失败自动回滚。
- **外部副作用诚实提示**：不伪装能回滚 `npm install` / `git` / 数据库写入，检测到未追踪 Shell 命令或二进制/超大文件时在弹窗里清晰标注。
- **ChangeJournal 隔离**：分叉克隆新会话时隔离原会话的 `changes.jsonl`，避免新会话回退时误动分叉前的旧文件。
- **分支切换零文件副作用**：`< 1/2 >` 永远只切对话分支，绝不写磁盘文件。
