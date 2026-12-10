# Composer 草稿持久化与侧栏草稿标识架构方案

> 状态：已修订定稿（2026-12-10）
> 范围：Renderer 层草稿架构升级（历史对话草稿 + 新建对话草稿跨重启持久化 + 侧栏统一右侧状态槽与草稿标识）
> 分层约束：纯 Renderer 侧演进，不改动 `studio-protocol`、`client-contract`、`studio-host`、`apps/desktop` IPC 与 `omp-patch/vendor`

---

## 1. 背景与当前架构痛点

当前应用的草稿能力分散在 4 处纯内存/半持久化状态中，导致三个直接缺口：① 历史对话虽在运行期保留草稿，但侧栏无状态提示；② 关闭应用或重启电脑后，历史对话与新建对话的未发送草稿全部丢失；③ 历史页单删 / 批量删除已归档会话与移除项目时缺少统一的草稿清理（目前仅 `AppShell.tsx` 的 `confirmSidebarDelete` 清理了内存草稿）。

| 现状模块 | 当前职责 | 架构缺口 |
| --- | --- | --- |
| `apps/renderer/src/composer/draftStore.ts` | 纯内存 `Map<owner, ComposerSnapshot>`，刻意脱离 React state 以满足 P0-5 击键预算 | 无订阅机制，侧栏无法感知草稿有无；未落盘，重启即清空；无多目标持久化与测试重置边界 |
| `apps/renderer/src/sidebar/provisionalThread.ts` | 混合托管「未发送新建草稿行」与「已发送待落盘过渡行」 | 两种生命周期耦合在纯内存缓存中；Host `session-catalog.ts` 过滤无 `message` 的空白 JSONL，重启后未发送草稿行必丢 |
| `apps/renderer/src/workbench/draftSession.ts` | 将新建草稿的模型/思考深度/权限模式（`DraftSessionPreset`）挂在 `fileTargets.scope(...).memory` | 纯内存且绑定 MDI `document.id`，重启或关窗重开后预设全部丢失 |
| `apps/renderer/src/conversationWorkspace/store.ts` | `flush()` 将打开窗口的 `documents` 写入 `localStorage` | ① 只保存当前打开窗口（切走的新建草稿文档被丢弃）；② 强行把未绑定草稿标题重置为 `"新对话"` 并清掉 `noContextFiles` |

同时必须严守 3 条既有工程红线：
1. **P0-5 击键预算（`App.composerPerf.test.tsx`）**：连续输入第 2、3、4… 个字符时，`AppShell` 与 `WorkbenchCanvas` 渲染次数必须严格为 `0`，且禁止触发额外 `getBoundingClientRect` / `getComputedStyle`；前 20 个字符的标题摘要更新不得逐键同步重渲侧栏或壳层。
2. **秘密隔离红线（`composer/secrets.test.tsx`）**：临时秘密（`ephemeral: true`）明文绝不触碰 DOM、`localStorage` 或 IndexedDB；且重启后 Runtime 内存中的临时秘密已销毁，不得留下死引用。
3. **大附件体积、内存与主线程流畅度（`composer/richPaste.ts` / `composer/ingest.ts`）**：富文本粘贴单图上限 `MAX_IMAGE_BASE64 = 28 MiB`（拖入/选图无硬上限），不能写入同步 `localStorage`，不能在每次敲字或防抖 flush 时反复哈希/重写几 MB base64，也不得在启动时把最高 128 MiB 的图片一次性全量载入 V8 堆内存。

---

## 2. 终态产品决策（已确认）

1. **持久化介质、懒加载与退场急救**：
   * Renderer 统一抽象 `DraftPersistence`，生产默认使用独立 IndexedDB 库 `omp-studio-drafts`（轻量元数据表 `records` + 内容哈希去重图片表 `blobs`），无 IDB 环境与测试默认降级纯内存实现。
   * **元数据全量水合 + 图片 `blobs` 按需懒加载**：应用启动时只读取轻量的 `records` 表，毫秒级恢复侧栏草稿图标与新建草稿列表；图片 `blobs` 仅对当前已打开窗口或用户实际切换打开的带图草稿按需异步加载（内存保留小容量图片 LRU），避免 128 MiB base64 常驻占用 ~256 MiB V8 堆内存并缩短启动水合窗口。
   * **图片立即落表**：贴图或图片批注属于低频离散操作，写入 `blobs` 表**直接异步执行，不等待 300ms 防抖**，杜绝最后 300ms 内贴图后关窗导致悬空 `blobId`。
   * **全局退场急救槽（`omp.draft-rescue.v1`）**：由全局单一持久化协调器管理（按 `storageKey` 合并所有 `targetId`，避免本机与 SSH 多目标互相覆盖），同时监听 `pagehide`、`beforeunload`、`visibilitychange(hidden)`（对齐 `dock/store.ts`），仅兜底尚未刷入 IDB 的轻量正文/胶囊**以及删除/升格墓碑（tombstone）**，彻底杜绝“清空/发送后 300ms 内退场导致草稿诈尸”。
   * **全平台与非 HTTPS 局域网兼容**：Desktop / Web / Mobile / SSH 远端目标一套代码全覆盖；在局域网非 HTTPS（`crypto.subtle` / `crypto.randomUUID` 缺失）环境下自动走确定性纯 JS fallback。
2. **新建对话草稿生命周期与操作逻辑**：
   * **完全保留现有空态复用交互**：空白新建对话不占侧栏（再次点击「新建对话」走 `reuseEmptyDraft` 原地复用）。
   * **明确 `DraftSessionPreset` 落盘边界**：用户**仅修改**了模型 / 思考深度 / 权限模式、但正文与可持久化胶囊均为空时，停留在当前窗口内存（继续阻止 `reuseEmptyDraft` 误复用），**不生成侧栏行、不写 IDB**；一旦输入非空正文或可持久化胶囊，自动升级稳定 `draftId` 并在所属项目侧栏生成独立新建草稿行，同时连同 `DraftSessionPreset` 与 `noContextFiles` 一并持久化。再次点击「新建对话」生成全新 `draftId`，互不冲突。
   * **未发送但已绑定空会话不丢失**：当新建草稿尚未发送，但已提前触发 `session.create`（如粘贴秘密触发 `prepareSecrets`、首次发送建会话成功但 `core.prompt` 失败回填、空分叉 `openForkedSession`、非 MDI `LegacyWorkbench`），草稿**保持 `kind: "new-chat"` 并挂接 `boundSessionId`**，确保重启后即使 Host `session-catalog.ts` 过滤 0 消息 JSONL，该草稿仍作为侧栏新建草稿行可见可恢复；直至消息真正进入 `submitted` 或在 `history.list` 中被观察到，才收归普通历史会话。
   * **跨重启完整保留**：重启应用/电脑后，所有非空新建草稿自动恢复到对应项目侧栏；关机前正打开的带草稿窗口随 `ConversationWorkspaceStore` 恢复并保留标题摘要、`draftId`、`DraftSessionPreset` 与 `noContextFiles`。
   * **新建草稿行菜单语义诚实**：未发送新建草稿行在侧栏右键 / `⋯` 菜单中**仅提供「丢弃草稿」**（不再展示误导性的「归档会话」项，因未发送草稿不存在可进归档列表的 Host 会话）。
3. **特殊载荷与安全策略（覆盖全部 14 种 `ComposerChipKind`）**：
   * **完整往返保留**：命名秘密（`@s:id`）、`file`、`dir`、`skill`、`agent`、`model`、`github`、`git-commit`、`browser`、`session`（含来源/URI/摘录）、普通 `paste`、磁盘路径或剪贴板 `image`。
   * **`video` 与会话内存引用**：保留具备持久化路径/URI（`path` / `atom.link`）的 `video` 胶囊；落盘前剥离仅在单次 Runtime 进程有效的内存 `sessionRef` 与 `atom.ref`（进程内内存态完整保留）。
   * **`mode` 瞬态模式胶囊**：不代表用户草稿正文，落盘前剥离；若剥离后草稿变空则视为空草稿。
   * **临时秘密（`ephemeral: true`）**：进程内切会话保留；**落盘前递归剥离**（同时检查 `chip.secretAtom?.ephemeral` 与 `chip.atom?.type === "secret" && chip.atom.ephemeral`，并递归展开嵌套在 `paste.content` 及其嵌套 `RichText` 数组内的临时秘密；若 `paste` 变空则移除该 `paste` 胶囊并重排编号）。剥离后重算归一化文档，若为空则不写 IDB、不写急救槽，并删除旧持久化记录。
   * **跨语言重启**：从持久化恢复 `ComposerDoc` 时按当前界面语言重新本地化图片、原子与会话引用胶囊标签（复用 `localizeImageChips` / `localizedAtomChipLabel`）。
4. **原图附件与容量护栏**：
   * 剪贴板/拖入原图字节独立存入 IDB `blobs` 表，按内容哈希去重；以 `WeakMap<PromptImage, string>` 按对象引用缓存哈希结果，避免敲字或防抖 flush 时重复计算。
   * 总图片预算 **128 MiB**（按 `blobs` 存储字节计量）；超预算按最久未编辑（`updatedAt` 升序）淘汰旧草稿的图片字节，保留其文字与非图片胶囊，不报错、不阻塞输入。反序列化遇缺失 `blobId`（LRU 淘汰或异常中断）时干净移除对应图片胶囊并重排 `[图N]`/`ImgN`，避免退化为错误文本 `@图1`。
   * 草稿条数上限 **200 条**（无按天过期 TTL），超限时按 `updatedAt` 最旧淘汰（排除当前激活 `owner`），同时回收孤儿图片 `blobs`。
5. **归档与删除联动**：
   * **归档会话（`session.archive`）**：保留草稿（侧栏隐藏，取消归档后草稿与图标原样恢复）。
   * **删除会话 / 删除已归档会话（`session.delete` / `session.deleteArchived`）**：统一挂在 `AppShell.tsx` 的 **`removeDeletedSessionViews`**（与 `getDefaultThumbStore().dropSession` 并列），一次覆盖侧栏删除、历史页单删与历史页批量删除已归档会话。
   * **移除项目（`workspace.remove`）**：始终清理该项目下所有未发送 `new-chat` 草稿；当 `deleteSessions === true` 时一并清理该项目下所有关联 `session` 草稿及孤儿 `blobs`（写入历史会话草稿时必须记录所属 `workspaceId`）。
6. **侧栏右侧统一状态槽与悬停交互**：
   * **收口为统一系统**：将分散的 `ThreadWaitChip`、`ThreadCompletedChip`、内联「草稿」胶囊、历史会话「草稿铅笔图标」与「相对时间」收口为统一的 **`ThreadTrailingSlot` 右侧槽位系统**（`sidebar/threadTrailing.ts` + `sidebar/ThreadTrailingSlot.tsx`）。
   * **语义区分**：历史对话行（含预览模式历史行）有未发送草稿时，在右侧槽位显示**铅笔草稿图标**覆盖相对时间；新建未发送草稿行保留现有灰色 `草稿` / `Draft` 文本胶囊。
   * **实时反馈**：当前激活行（`active`）敲下首个非空字符时立刻亮起草稿图标，发送或清空后立刻恢复相对时间。
   * **右侧槽位优先级**：`wait`（待确认/待审核/待回答） > `running`（运行中，右侧留空） > `completed`（刚完成） > `new-draft`（新建未发送草稿胶囊） > `draft-icon`（历史会话草稿图标） > `time`（相对时间 `2h` / `3d`） > `none`。
   * **分层悬停策略（并修复现存 Bug）**：
     * **阻断态（`wait`）**：`data-trailing-hover="keep"`，悬停行时**保持胶囊常显、不弹出 `.t-actions`**（用户仍可通过整行右键菜单操作），同时修复 `sidebar.css:291` 与 `:444` 冲突导致的悬停双消失 Bug。
     * **被动信息态（`completed` / `new-draft` / `draft-icon` / `time`）**：`data-trailing-hover="reveal"`，悬停行时右侧元素平滑淡出并**同步收缩占位宽度**，原有 `.t-actions` 位置与行为不变、直接覆盖原位，与 `--title-fade: 58px` / `--title-clear: 40px` 精确对齐（避免 `.t-wait` 隐身占宽导致标题右侧出现大片空白）。
     * 历史草稿图标保留 `role="img"` 与 `aria-label`，不挂不可达的 `data-tip`（因悬停瞬间 `.t-meta` 会立即收缩让位给 `.t-actions`）。

---

## 3. 目标架构设计：统一草稿中心（`composer/draftStore` 升级）

将零散的草稿状态收敛为高内聚的 Renderer 模块族（位于 `apps/renderer/src/composer/`），核心原则：**内存同步读 + 存在性/防抖摘要订阅 + 元数据全量水合与图片懒加载 + 全局退场墓碑急救 + 边界安全清洗**。

### 3.1 模块划分

| 文件 | 职责 |
| --- | --- |
| `composer/draftSanitize.ts`（新增） | 纯函数序列化、清洗与裁剪层：① 递归剥离 `ephemeral: true`（含嵌套 `paste`）、剥离 `mode` 胶囊、清理跨重启失效的 `sessionRef`/`atom.ref`；② `hasPersistableDraft(snapshot)` 统一判定；③ `WeakMap<PromptImage, string>` 哈希缓存（`crypto.subtle` + 纯 JS fallback）与图片 `blobId` 拆装、缺失 blob 剥离重排、按当前语言本地化标签；④ 200 条记录上限与 128 MiB 图片 LRU 淘汰计算 |
| `composer/draftPersistence.ts`（新增） | 持久化接口 `DraftPersistence` + IndexedDB 实现（`omp-studio-drafts`：`records` + `blobs` 双表）+ 纯内存实现（单测与无 IDB 环境）+ **全局 `DraftRescueCoordinator`**（单键 `omp.draft-rescue.v1`，按 `storageKey` 合并多 `targetId` 的 upsert 与 deletion tombstone，监听 `pagehide` / `beforeunload` / `visibilitychange(hidden)`） |
| `composer/draftStore.ts`（重构升级） | 统一草稿中心 `ComposerDraftBook`：按 `[targetId, preview]` 隔离实例；统一管理 `session` 与 `new-chat`（含 `boundSessionId`）；保持 `get(owner)` / `set(owner, snapshot, meta?)` 向后兼容；提供 `subscribePresence`、`subscribeNewChats`（防抖标题）、`hydrateMetadata`、`ensureBlobsLoaded`、`bindSession`、`promoteToHistory`、`deleteSession`、`deleteWorkspace`、`hasPersistableDraft` 与 `__resetComposerDraftBooksForTests` |
| `sidebar/provisionalThread.ts`（收敛） | 职责瘦身：只负责「已发送但尚未落入 `history.list` 的过渡行（`submitted: true`）」以及非 MDI 遗留回退；不再承担未发送新建草稿的跨重启持久化 |
| `sidebar/threadTrailing.ts` + `sidebar/ThreadTrailingSlot.tsx`（新增，替代 `ThreadWaitChip.tsx` 与 `ThreadCompletedChip.tsx`） | 侧栏会话行右侧统一状态槽：单一联合类型与纯函数裁决 `wait / running / completed / new-draft / draft-icon / time / none` 优先级、视觉令牌、无障碍标签与悬停策略 |
| `sidebar/AppSidebar.tsx` + `styles/sidebar.css` + `icons.tsx` + `i18n/locales/{zh,en}.ts` | 订阅当前 `ComposerDraftBook` 的存在性集合与新建草稿列表；真实历史行、预览历史行、新建草稿行统一接入 `ThreadTrailingSlot`；按 `data-trailing-hover` 收口样式并清理 `sidebar.css` 散落补丁 |

### 3.2 核心数据模型

```ts
export type DraftKind = "session" | "new-chat";

/** 内存态记录（允许暂存当次会话的 ephemeral 临时秘密；图片可按需懒加载） */
export type ComposerDraftRecord = {
  readonly key: string; // session: sessionId / previewThreadId; new-chat: draftId
  readonly kind: DraftKind;
  readonly targetId: string | null; // null = local, string = SSH target id
  readonly workspaceId?: string; // new-chat 归属项目侧栏；session 必记（用于 deleteSessions 删项目级联清理）
  readonly boundSessionId?: string; // new-chat 提前 session.create 但未发送时的已绑定会话 ID
  readonly snapshot: ComposerSnapshot;
  readonly pendingBlobIds?: readonly string[]; // 尚未从 IDB blobs 表载入内存的图片 ID
  readonly titlePreview?: string; // new-chat 标题摘要（与 provisionalThreadTitle 同源，截断至 20 码点）
  readonly preset?: DraftSessionPreset; // model / thinking / approvalMode
  readonly noContextFiles?: boolean;
  readonly updatedAt: number;
};

/** 落盘记录（ephemeral / mode / 瞬态 ref 已剥离，图片字节替换为 blobId 引用） */
export type PersistedDraftRecord = {
  readonly storageKey: string; // JSON.stringify([targetId, kind, key])
  readonly version: 1;
  readonly key: string;
  readonly kind: DraftKind;
  readonly targetId: string | null;
  readonly workspaceId?: string;
  readonly boundSessionId?: string;
  readonly doc: SerializedComposerDoc; // chip.image 替换为 imageBlobId
  readonly text: string;
  readonly titlePreview?: string;
  readonly preset?: DraftSessionPreset;
  readonly noContextFiles?: boolean;
  readonly blobIds: readonly string[];
  readonly updatedAt: number;
};

export type PersistedDraftBlob = {
  readonly blobId: string; // sha256(mimeType + ":" + base64) 或非安全上下文确定性哈希 + 长度
  readonly mimeType: ImageMimeType;
  readonly data: string; // 原始 base64，不降采样
  readonly bytes: number; // data.length（计入 128 MiB 预算）
};

/** 退场急救槽条目（支持删除/升格墓碑，防止 300ms 内退场复活） */
export type DraftRescueEntry =
  | { readonly op: "put"; readonly record: PersistedDraftRecord }
  | { readonly op: "delete"; readonly storageKey: string; readonly updatedAt: number };
```

> **预览模式隔离**：`preview === true` 时 `sessionComposerDraftBook(targetId, true)` 强制使用纯内存 `DraftPersistence`，且不向全局 `DraftRescueCoordinator` 注册，绝不读取或写入真实用户的 IndexedDB 与 `localStorage` 急救槽。

---

## 4. 核心机制与关键流程

### 4.1 守住 P0-5 击键性能红线（两层订阅 + 标题摘要防抖，零打扰 `AppShell`）

`ComposerDraftBook` 对外暴露两类轻量订阅接口（均支持 `useSyncExternalStore`，返回稳定引用）：

1. **`subscribePresence(listener)` + `getPresenceSnapshot(): ReadonlySet<string>`**
   * **触发条件**：仅当某个 `key`（含 `boundSessionId` 映射）的「无草稿 ↔ 有草稿」布尔状态翻转，或完成启动水合时，才替换 `Set` 引用并同步通知订阅者。
   * **连续打字零触发**：敲入第 2、3、4… 个字符只原地更新内存 `Map`，`presenceSet` 引用完全不变，`AppSidebar`、`AppShell`、`WorkbenchCanvas` 均不重渲染。
2. **`subscribeNewChats(listener)` + `getNewChatsSnapshot(): readonly NewChatDraftSummary[]`**
   * **增删/排序边界立即通知**：首次出现非空内容、清空、删除或启动水合时立刻通知侧栏展示/移除该新建草稿行。
   * **标题摘要更新防抖合并（140ms）**：在输入第 2~20 个码点期间，`titlePreview` 变更不逐键同步通知 `AppSidebar`，而是经 **140ms 防抖**（对齐 `useComposerDraft` 停顿窗口）后合并发布一次；超过 20 个码点后的继续输入 0 通知。文档标题（`mdi.store.updateDocument`）同样只在边界或防抖停顿后同步，避免触发 `AppShell` / `WorkbenchCanvas` 逐键重渲。
   * **直接订阅点**：由 `AppSidebar` 内部直接订阅当前 `sessionComposerDraftBook(executionTarget.id, preview)`，**不把草稿集合放进 `AppShell` React state**。

### 4.2 新建对话草稿的身份统一、升格与冷启动水合竞态防护

1. **稳定 `draftId` 规则与 `workspaceId` 补绑**：
   * 空白初始窗口允许以 `ref.draftId === "initial"` 启动；仅配置 `DraftSessionPreset` 但无正文/胶囊时维持内存态（继续阻止 `reuseEmptyDraft` 复用），不生成侧栏行、不落盘。
   * **一旦出现可持久化非空内容**，若当前 `ref.draftId === "initial"`，立即生成稳定 UUID（`crypto.randomUUID()`，非安全上下文走纯 JS UUIDv4 fallback），通过 `mdi.store.updateDocument` 写回 `document.ref.draftId`，并在 `ComposerDraftBook` 中以该 `draftId` 作为 `key` 连同 `preset`、`noContextFiles` 一并落账。
   * 若首字输入瞬间项目列表尚未完成加载导致 `workspaceId` 暂为 `undefined`，待 `dockSelection.project` 解析后立即调用 `draftBook.attachWorkspace(draftId, workspaceId)` 补齐归属，避免草稿滞留不可见。
2. **发送与提前建会话的生命周期分离**：
   * **提前 `session.create` 但未发送**（如 `prepareSecrets` 粘贴秘密、空分叉 `openForkedSession`、或 `sendPrompt` 建会话成功但 `core.prompt` 失败回填）：调用 `draftBook.bindSession(draftId, sessionId)`，记录**保持 `kind: "new-chat"` 并挂接 `boundSessionId: sessionId`**，内存建立 `sessionId ↔ draftId` 索引，使重启后仍能在侧栏恢复（不会被 Host 0 消息过滤吞掉）。
   * **消息真正发送进入 `submitted`（或 `history.list` 已出现该 `sessionId`）**：若输入框已清空发送，删除对应 `new-chat` 记录（并写入删除墓碑、回收孤儿 `blobs`），由 `ProvisionalThreadStore`（`submitted: true`）接棒展示运行态过渡行；若在已发会话上继续编辑下一条草稿，则自然按 `kind: "session"` 以 `sessionId` 落账。
3. **窗口恢复对齐（`conversationWorkspace/store.ts`）**：
   * `ConversationWorkspaceStore` 接收/查询 `hasPersistableDraft(targetId, draftId)`（使用与落盘同源的 `hasPersistableDraft` 判定，自动排除仅含 `ephemeral` 临时秘密或 `mode` 胶囊的空壳草稿）：
     * 对未绑定 `sessionId/historyId` 但存在可持久化草稿的文档，**保留其真实 `draftId`、`title` 摘要与 `noContextFiles`**；
     * 仅对真正无持久草稿的初始文档回退 `"新对话"` / `"New conversation"` 并清理 `noContextFiles`。
   * 点击侧栏恢复出的新建草稿行时：若已关联 `boundSessionId` 则带上 `sessionId` 与 `draftId` 打开，否则 `openFromDirectory({ targetId, workspaceId, draftId, ...(noContextFiles ? { noContextFiles: true } : {}) }, draft.titlePreview)`，完整恢复正文、胶囊、原图（按需载入 `blobs`）、`DraftSessionPreset` 与 `noContextFiles`。
4. **冷启动水合与竞态防覆盖**：
   * 应用启动时先执行全局 `DraftRescueCoordinator.mergeIntoDb()`（把所有目标的急救槽 upsert 与 tombstone 合并入 IDB 后再清理 `omp.draft-rescue.v1`），再由当前目标的 `draftBook.hydrateMetadata()` 异步载入轻量 `records` 表并置 `hydrated = true`。
   * **水合门控**：在 `hydrated === false` 期间，对从 `ConversationWorkspaceStore` 恢复出来的非 `"initial"` 草稿文档：① `AppShell` 同步标题的 `useEffect` 不得用回退值 `"新对话"` 覆盖已恢复的 `document.title`，也不触发清掉 `noContextFiles` 的 `flush()`；② `reuseEmptyDraft` 对此类尚未水合完成的文档返回 `false`，防止误复用。
   * **无覆盖回填**：水合完成后，若当前已挂载 `WorkbenchCanvas` 的用户编辑脏标记仍为 `false` 且对应 `owner` 存在恢复草稿，自动调用 `replaceDraft` 回填正文/胶囊（按当前语言本地化标签）与 `DraftSessionPreset`；若该草稿含 `pendingBlobIds`，立即异步拉取 `blobs` 并在用户仍未改写对应图片芯片的前提下回填原图字节。一旦用户已手动编辑，始终以用户输入为准，绝不覆盖。

---

## 5. 持久化、安全清洗与容量回收（GC）

### 5.1 写入节奏、图片直写与全局退场急救槽

1. **常规文本/元数据写入（300ms 防抖异步 IDB）**：
   * 敲字时同步更新内存 `Map`（零阻塞），记录进 `dirtyKeys` 并调度 300ms 防抖 flush。
   * Flush 时先运行 `sanitizeForPersistence(record)`：若清洗后为空，对 IDB `records` 执行 `delete(storageKey)`；否则执行 `put(persistedRecord)`，完成后清理孤儿 `blobs` 并执行容量预算检查。
2. **图片 `blobs` 立即异步直写**：
   * 当 `set()` 检测到草稿中出现新的未缓存 `PromptImage`（粘贴、拖入或图片批注产生），立即基于 `WeakMap<PromptImage, string>` 计算/取回 `blobId`，**立即异步写入 IDB `blobs` 表**（若 `blobId` 已存在则跳过），不等待 300ms 防抖。
3. **全局退场同步急救槽（`omp.draft-rescue.v1`）**：
   * 由全局单例 `DraftRescueCoordinator` 托管所有非预览 `ComposerDraftBook`，统一监听 `pagehide`、`beforeunload`、`visibilitychange(document.visibilityState === "hidden")`。
   * 退场触发时遍历所有存在未落盘变更（含新增、更新、**删除/清空/升格**）的 `book`：
     * 非空脏草稿经 `sanitizeForPersistence` 剥离 `ephemeral`/`mode` 与图片 base64，仅写轻量 `PersistedDraftRecord`（含 `blobIds` 引用），记为 `{ op: "put", record }`；
     * 已清空/发送/删除/升格旧键的未落盘删除，记为 `{ op: "delete", storageKey, updatedAt }` 墓碑；
     * 与现有急救槽按 `storageKey` 合并（新 `updatedAt` 胜出），总大小限额 256 KiB（超限时按 `updatedAt` 保留最新条目与全部 delete 墓碑）。
   * 下次启动时全局一次性将 `omp.draft-rescue.v1` 全量条目（覆盖所有 `targetId`）按 `updatedAt` 合并应用至 IDB（`put` 写记录、`delete` 删记录），全部落入 IDB 后再 `localStorage.removeItem("omp.draft-rescue.v1")`。

### 5.2 秘密与特殊胶囊清洗规则（`composer/draftSanitize.ts`）

* **递归清洗规则**：遍历 `snapshot.doc.nodes`（以及 `paste` 原子内部的 `flattenRichText(atom.content)`，支持嵌套 `paste`）：
  * `chip.kind === "secret" && (chip.secretAtom?.ephemeral === true || (chip.atom?.type === "secret" && chip.atom.ephemeral === true))` → **移除该节点**；
  * `paste` 原子内部的 `{ type: "secret", ephemeral: true }` → **移除该 part**（若 `paste` 递归清洗后变空，移除该 `paste` 胶囊，其余 `paste` 重排 `n`）；
  * `chip.kind === "mode"` → **移除该节点**；
  * 命名秘密（`ephemeral !== true`，如 `@s:deploy`）无明文且跨重启有效 → **保留**；
  * `video` / `paste` / `image` 上仅限单次 Runtime 进程有效的 `sessionRef` 与 `atom.ref` → **落盘剥离**（保留 `path` / `atom.link` / `atom.content` / `imageBlobId` 等持久字段）。
* **清洗后重算与空判断**：对清洗后的 `ComposerDoc` 执行 `normalizeDoc` 并通过 `snapshotFromDoc` 重建 `text` / `richText` / `images`；若结果满足 `snapshotIsEmpty(sanitized)`，则视作空草稿——`hasPersistableDraft` 返回 `false`，不写 IDB、不写 `put` 急救条目，并对已有持久化记录写 `delete`（及墓碑）。
* **读盘还原与缺失 blob 兜底**：按 `imageBlobId` 回填 `PromptImage`；若因 128 MiB LRU 淘汰或异常中断找不到对应 `blob`，移除该无路径剪贴板图片节点，重新编号剩余 `[图N]`/`ImgN` 并按当前语言调用标签本地化，再重建 `ComposerSnapshot`。

### 5.3 容量上限、LRU 淘汰与生命周期联动

| 触发事件 | 清理动作 |
| --- | --- |
| 发送消息 / 清空输入框 / 主动丢弃草稿 | 同步删除内存记录 + 记入 dirty deletion（退场写 tombstone）+ 异步删 IDB `records` 对应行 + 清理无引用 `blobs` |
| 归档会话（`session.archive`） | **保留草稿**（仅随历史行隐藏；取消归档后草稿与侧栏图标自动恢复） |
| 删除会话 / 删除已归档会话（`AppShell.tsx` `removeDeletedSessionViews`） | 调用 `draftBook.deleteSession(sessionId)`（同步覆盖侧栏删除、历史页单删、已归档批量删除），彻底删除草稿、关联 `boundSessionId` 新建草稿及孤儿 `blobs` |
| 移除项目（`AppShell.tsx` `confirmRemoveProject` / `workspace.remove`） | 始终调用 `draftBook.deleteWorkspace(workspaceId, { includeSessions: deleteSessions })`：必删该项目全部 `new-chat` 草稿；`deleteSessions === true` 时一并删除该项目关联的历史 `session` 草稿及孤儿 `blobs` |
| 草稿总数超过 **200 条** | 按 `updatedAt` 从旧到新淘汰多余记录（排除当前激活 `owner`），回收孤儿 `blobs` |
| 图片总字节超过 **128 MiB** | 按 `updatedAt` 从旧到新剥离旧草稿中的剪贴板图片（保留文字与非图片胶囊），删除无引用 `blobs`；不弹窗、不抛错 |

---

## 6. 侧栏右侧统一状态槽（`ThreadTrailingSlot`）与样式规范

将原先分散在 `ThreadWaitChip.tsx`、`ThreadCompletedChip.tsx`、`AppSidebar.tsx` 内联草稿标签和两处三元时间戳逻辑中的右侧展示，合并为统一的数据驱动槽位系统；同时兼容既有 CSS 类名（`.t-wait` / `.has-wait` / `.has-completed`）以免破坏既有测试契约（如 `AppSidebar.completedPin.test.tsx`）。

### 6.1 统一模型与纯函数裁决（`apps/renderer/src/sidebar/threadTrailing.ts`）

```ts
export type ThreadTrailingHoverMode = "keep" | "reveal";

export type ThreadTrailingState =
  | { readonly kind: "wait"; readonly waitKind: ThreadWaitKind } // 待确认(amber) / 待审核(purple) / 待回答(blue)
  | { readonly kind: "running" }                                 // 运行中（左侧 .t-gutter 转圈，右侧留空）
  | { readonly kind: "completed" }                               // 本轮已结束(gray)
  | { readonly kind: "new-draft" }                               // 新建未发送草稿胶囊(gray)
  | { readonly kind: "draft-icon" }                              // 历史会话未发送草稿铅笔图标
  | { readonly kind: "time"; readonly label: string }            // 相对时间（2h / 3d）
  | { readonly kind: "none" };

export function resolveThreadTrailingState(input: {
  readonly wait?: ThreadWaitKind;
  readonly running?: boolean;
  readonly completed?: boolean;
  readonly unsentNewChat?: boolean;
  readonly hasDraft?: boolean;
  readonly timeLabel?: string;
}): ThreadTrailingState {
  if (input.wait) return { kind: "wait", waitKind: input.wait };
  if (input.running) return { kind: "running" };
  if (input.completed) return { kind: "completed" };
  if (input.unsentNewChat) return { kind: "new-draft" };
  if (input.hasDraft) return { kind: "draft-icon" };
  if (input.timeLabel) return { kind: "time", label: input.timeLabel };
  return { kind: "none" };
}

/** 阻断态（wait）悬停保活，避免用户准备点进处理时胶囊闪烁或误点归档；其余被动信息态统一让位给 .t-actions。 */
export function trailingHoverMode(state: ThreadTrailingState): ThreadTrailingHoverMode {
  return state.kind === "wait" ? "keep" : "reveal";
}
```

### 6.2 单一槽位组件与侧栏接入（`sidebar/ThreadTrailingSlot.tsx` + `AppSidebar.tsx`）

1. **视觉映射表驱动（`ThreadTrailingSlot.tsx`）**：
   * 胶囊家族（`wait` / `completed` / `new-draft`）共用单一配置表（`tone: "amber" | "purple" | "blue" | "gray"` + i18n key），统一渲染 `<span className="t-wait chip ${tone} xs" role="status" aria-label={label}>{label}</span>`。
   * 历史草稿图标（`draft-icon`）渲染紧凑元数据形态，占据原时间槽位（保留无障碍 `aria-label`，不挂悬停即失的 `data-tip`）：
     ```tsx
     <span
       className="t-meta is-draft"
       role="img"
       aria-label={t("sidebar.unsentDraft")}
     >
       <Icon name="draft-pencil" extra="sm" />
     </span>
     ```
   * 相对时间（`time`）渲染 `<span className="t-meta">{state.label}</span>`；`running` / `none` 返回 `null`。
   * 移除旧的 `ThreadWaitChip.tsx` 与 `ThreadCompletedChip.tsx`（所有测试与引用统一迁至 `ThreadTrailingSlot`）。
2. **`AppSidebar.tsx` 统一接入**：
   * 在 `AppSidebar` 内通过 `useSyncExternalStore` 订阅 `draftBook.subscribePresence` / `draftBook.getPresenceSnapshot` 与 `draftBook.subscribeNewChats` / `draftBook.getNewChatsSnapshot`。
   * 真实历史行、预览历史行、新建草稿行与已发送过渡行全部统一调用 `resolveThreadTrailingState(...)`：
     * 历史行（含当前 `active` 行）传入 `hasDraft: draftPresence.has(preview ? thread.id : (entry.sessionId ?? ""))` 与 `timeLabel`；
     * 新建未发送草稿行（来自 `newChats`，按 `updatedAt` 降序排入 `rows` 的 `rank = 2` 档位并计入 `PROJECT_THREADS_INITIAL` 分页 `remaining`）：传入 `unsentNewChat: true`；`active` 高亮判定为当前文档未绑定正式会话且 `mdi.document.ref.draftId === draft.key`（或已绑定会话命中 `activeProvisionalSessionId === draft.boundSessionId`）；行菜单仅提供「丢弃草稿」（`sidebar.discardDraft`），不提供「归档会话」。
     * 已发送过渡行（来自 `provisionalThreads`）传入 `running` 等状态；若其 `sessionId` 已出现在 `history.list` 则自然去重。
   * `.thread-row` 上同时挂 `data-trailing-hover={trailingHoverMode(trailing)}` 与兼容类名（`has-wait` / `has-completed` / `has-error`），悬停操作区 `.t-actions` 结构与位置完全不变。

### 6.3 图标、CSS 收口与现存 Bug 修复

* **图标（`apps/renderer/src/icons.tsx`）**：新增 `draft-pencil`（16×16 纯 stroke，无内联 `stroke-width`，与现有 `pencil` 重命名图标通过底线区分）：
  ```ts
  "draft-pencil": '<path d="M10.5 2.5 13.5 5.5 5.5 13.5l-3.5.5.5-3.5z"/><path d="M9.5 13.5H14"/>',
  ```
* **样式收口（`apps/renderer/src/styles/sidebar.css`）**：
  * 严格遵循 `scripts/check-renderer-motion.mjs`（所有过渡命名具体属性，仅使用 `--dur-*` / `--ease-*` token，禁止字面时长与 `transition: all`）。
  * **修复 `has-wait` 悬停双消失 Bug**：原第 444 行全局 `.thread-row:hover .thread .t-wait { opacity: 0; }` 与第 291 行 `.thread-row.has-wait:hover .t-actions { opacity: 0; }` 互相冲突。统一改按 `data-trailing-hover` 驱动：
    * `[data-trailing-hover="keep"]`（`wait` 行）：悬停时不露出 `.t-actions`，**保持 `.t-wait` 不淡出不收缩**，标题遮罩保持 `--title-fade: 18px; --title-clear: 0px;` 与窄跑马灯偏移；
    * `[data-trailing-hover="reveal"]`（`completed`、`new-draft`、`draft-icon`、`time`）：悬停时 `.t-meta` 按既有规则 `opacity: 0; max-width: 0;` 收缩；`.t-wait` 同步淡出并收缩占位（`opacity: 0; max-width: 0; padding-inline: 0; border-width: 0; visibility: hidden;`，过渡属性显式枚举并复用 `var(--dur-fast) var(--ease-out)`），确保标题与原位 `.t-actions`（`right: var(--sp-4)`）及 `--title-fade: 58px` / `--title-clear: 40px` 精确衔接；移除原第 1635–1636 行的 `.has-completed` 末尾补丁。
  * 历史草稿图标修饰类复用 `.t-meta` 退让与坐标：
    ```css
    .thread .t-meta.is-draft {
      display: inline-flex;
      align-items: center;
      color: var(--text-3);
    }
    .thread.active .t-meta.is-draft {
      color: var(--accent);
    }
    ```
* **国际化（`apps/renderer/src/i18n/locales/{zh,en}.ts`）**：
  * `sidebar.unsentDraft`：`zh` → `"有未发送草稿"`，`en` → `"Unsent draft"`；
  * `sidebar.discardDraft`：`zh` → `"丢弃草稿"`，`en` → `"Discard draft"`；
  * 遵循 `docs/localization.md`，同页 `zh → en → zh` 切换即时生效。

---

## 7. 实施分工与验证矩阵

### 7.1 推荐三子代理阶段分工（严格无文件冲突）

| 阶段 / 角色 | 独占文件范围 | 交付目标 |
| --- | --- | --- |
| **Phase 1 · 子代理 A（草稿持久化与统一草稿中心）** | `apps/renderer/src/composer/{draftSanitize.ts, draftPersistence.ts, draftStore.ts, draftStore.test.ts}` | 实现安全清洗（14 种胶囊、递归 `ephemeral`、`mode` 剥离、缺失 blob 重排、哈希 `WeakMap` + 非 HTTPS fallback）、IDB 双表 + 全局多目标 tombstone 急救槽、`ComposerDraftBook`（向后兼容 `get/set`、两层订阅 + 140ms 标题防抖、元数据水合 + 图片懒加载、测试重置）及全套单测 |
| **Phase 1 · 子代理 B（侧栏统一状态槽、图标、CSS 与 i18n）** | `apps/renderer/src/sidebar/{threadTrailing.ts, ThreadTrailingSlot.tsx, threadTrailing.test.ts}`、`icons.tsx`、`styles/sidebar.css`、`i18n/locales/{zh,en}.ts` | 实现 `resolveThreadTrailingState` / `trailingHoverMode` / `ThreadTrailingSlot`，新增 `draft-pencil` 图标与双语文案，按 `data-trailing-hover` 收口 `sidebar.css`（修复 `has-wait` 悬停双消失与 `.t-wait` 悬停宽占位，通过 `motion` 检查）及单测（不提前删除旧组件，保持 Phase 1 编译全绿） |
| **Phase 2 · 子代理 C（壳层接缝、窗口恢复、侧栏接入与集成测试）** | `apps/renderer/src/conversationWorkspace/store.ts`、`apps/renderer/src/sidebar/{provisionalThread.ts, AppSidebar.tsx, AppSidebar.draftIcon.test.tsx}`（并移除 `ThreadWaitChip.tsx`、`ThreadCompletedChip.tsx`）、`apps/renderer/src/workbench/{AppShell.tsx, WorkbenchCanvas.tsx, types.ts}`、`apps/renderer/src/App.dockDraftSession.test.tsx`、`doc/feature-index.md` | 将子代理 A/B 接入全链路：`"initial"` 首次可持久化编辑升级 UUID、`workspaceId` 补绑、`bindSession` 防孤儿、冷启动水合门控与无覆盖回填、`store.flush()` 保真、`removeDeletedSessionViews` / `confirmRemoveProject` 级联清理、`AppSidebar` 订阅与新建草稿行菜单、集成与回归测试 |

> **主控（Orchestrator）收尾**：合并审查全部改动，执行全量定向门禁与 `App.composerPerf.test.tsx` / `secrets.test.tsx` / `RewindFork.test.tsx` / `i18n.test.ts` / `check.mjs`，确认零回归后汇总交付。

### 7.2 必补测试与验证门禁

* **新增/扩展单测**：
  1. `composer/draftStore.test.ts`：存在性订阅边界（首字触发，第 2/3/4 字 0 触发）与 `subscribeNewChats` 140ms 标题防抖；`ephemeral: true`（含嵌套 `paste`）与 `mode` 胶囊落盘彻底剥离且不触 `localStorage`；贴图立即写 `blobs` + `WeakMap` 哈希去重 + 缺失 `blob` 降级重排 + 128 MiB LRU 淘汰（文字保留）；200 条上限淘汰与孤儿 `blobs` 回收；全局多目标 `pagehide` / `beforeunload` 急救槽（含删除墓碑防诈尸）；启动仅水合元数据 + 图片按需懒加载；预览模式不碰 IDB / `localStorage`。
  2. `sidebar/threadTrailing.test.ts` + `sidebar/AppSidebar.draftIcon.test.tsx`：`resolveThreadTrailingState` 全优先级矩阵与 `trailingHoverMode`；历史行与当前激活行实时亮起 `.t-meta.is-draft`（且无不可达 `data-tip`）；`wait` / `running` / `completed` 优先级覆盖草稿图标；新建未发送草稿行保留灰色 `草稿` 胶囊、仅提供「丢弃草稿」菜单且正确高亮 `active`；`wait` 行悬停保持胶囊可见不丢失；`zh → en → zh` 文案热切。
  3. 重启恢复集成测试（`App.dockDraftSession.test.tsx` 扩展）：多条新建草稿并发不冲突；仅改 `DraftSessionPreset` 空文本不占侧栏、输入后连同预设与 `noContextFiles` 一并跨重挂恢复；`prepareSecrets` 提前建空会话未发送重启后仍可在侧栏恢复；冷启动水合期间不被 `"新对话"` 覆盖；归档保留、取消归档恢复；侧栏删除 / 历史页删除 / 移除项目彻底清除。
* **必跑门禁**（本机存在 `.tools/build-cache/run.cjs` 时优先经其执行）：
  * `node .tools/build-cache/run.cjs node scripts/check.mjs --fast`（`arch` / `selects` / `motion` / 全包增量编译）
  * 定向核心套件（`npx vitest run` 于 `apps/renderer`）：
    * `src/App.composerPerf.test.tsx`（必须 0 击键回归）
    * `src/composer/secrets.test.tsx`
    * `src/composer/draftStore.test.ts`
    * `src/conversation/RewindFork.test.tsx`
    * `src/App.dockDraftSession.test.tsx`
    * `src/sidebar/threadTrailing.test.ts`、`src/sidebar/provisionalThread.test.ts`、`src/sidebar/AppSidebar.*.test.tsx`
    * `src/i18n/i18n.test.ts`
  * `node .tools/build-cache/run.cjs npm run check -- --only renderer`
  * 真实/预览模式人工核验：侧栏悬停过渡（`wait` 保活、`completed`/`new-draft`/`draft-icon`/`time` 平滑让位）、多条新建草稿不冲突、`zh → en → zh` 同页热切、关闭并重启 Electron 桌面应用后的完整恢复效果。
