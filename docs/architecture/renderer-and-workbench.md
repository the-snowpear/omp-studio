# Renderer、统一窗口与对话流架构

本文是 [架构总览](../architecture.md) 的前端专题，说明 `apps/renderer` 中最容易发生职责交叠的六大核心子系统及其唯一权威边界。

---

## 1. 统一窗口几何与 Dock 投影

OMP Studio 支持主对话拖出、贴边/贴角吸附、递归分屏、侧栏/底栏停靠、浮窗 Pin 与桌面独立系统窗口。为防止几何状态分裂，严格遵守**单权威 + 只读投影**结构：

- **唯一几何权威**：`apps/renderer/src/dock/windows.ts`（`WorkbenchWindows`）唯一持有对话窗口与工具窗口的几何、递归分割树、停靠分区、吸附热区与恢复位置。
- **只读投影层**：`dock/`（`DockRegions`、`WindowFrame`、`MinimizedCapsule`）与 `conversationWorkspace/` 仅消费投影结果，不在组件内部另建平行几何状态。
- **稳定宿主（Stable Host）**：拖动、折叠主导航、对话停靠到工具区（`conversation:` 面板）或弹出独立系统窗口（`NativeFloat`）时，复用同一个底层内容宿主，避免卸载重挂导致终端断连、草稿丢失或滚动位置重置。
- **面板注册**：所有工具面板统一在 `apps/renderer/src/panels/registry.ts` 声明，并在 `dock/toolGroups.ts` 分类。

---

## 2. 对话数据流、虚拟化与切换稳态

```mermaid
flowchart LR
  Host["Host 事件 / 归档分页"] --> Client["@omp-studio/client<br/>reducer.ts (仅推进 cursor)"]
  Host --> Source["conversationSource.ts<br/>(先订阅后打开 + watermark 去重)"]
  Source --> Store["conversationStore.ts<br/>(有界 2,000 items / 24 MiB)"]
  Store --> VM["conversationViewModel.ts<br/>(RAF 合并 + 按行标脏)"]
  VM --> VList["ConversationVirtualList.tsx<br/>(@tanstack/react-virtual)"]
```

- **内存有界**　`conversationStore.ts` 默认保留 2,000 条记录或 24 MiB。普通工具实时文本保留末尾 64 KiB，正式回复保留开头，实时正文块上限 256 KiB。超长内容能否展开取决于[字段的公开范围与可读引用](conversations/README.md#content)。
- **内容与着色**　[内容引擎](../../apps/renderer/src/content/) 复用稳定片段，流式尾部按需更新。代码框先呈现正文，符合条件的代码交给 Shiki Worker。未执行的工具参数预览跳过高亮。
- **虚拟化与跟底**：`@tanstack/react-virtual` 动态测高（缓存上限 8,192 行，首次未测先挂尾 20 行）；唯一 `ResizeObserver` 负责自动跟底，用户手势上滚即脱离。
- **会话切换稳态（`conversationSwitchPhase.ts`）**：切换会话采用 `leaving`（保留旧 DOM 防白屏）→ `settling`（隐身测量两帧稳定行高）→ 淡入，消除闪烁与跳动。

### 2.1 左侧对话目录

`ConversationWorkspaceStore` 持有当前工作台的目录。切换文档复用同一个 `PersistentWorkbenchShell` 和 `AppSidebar`。侧栏直接订阅目录，正文流的进度更新不参与排序。切换预览或卸载工作台时释放订阅、共享时钟和资源计数。预览目录 `PreviewDirectorySource` 只读取演示数据，语言切换时重新订阅对应的会话树。

- **Host 和连接**　JSONL 是历史来源。Host 共享 `SessionCatalogIndex`，SQLite Worker 保存可重建缓存。声明 `historyDirectory` 的连接通过 `history.directoryIndex` 续读不可变快照，展开历史路径时单独读取 `history.directoryDetails`。订阅就绪与 `history.changed` 驱动对账，读完一整份快照再发布。旧 Host 由同一控制器降级读取 `history.list`。历史页、首页与命令面板仍可单独读取完整历史记录。
- **数据归属**　`ConversationDirectoryHub` 按执行目标组织 `TargetDirectoryController`。每个目标和工作区有自己的 `ProjectDirectoryStore`，分别订阅项目、目录记录和行。切换连接时核对权威身份与世代，工作区修订互不影响。离线后保留本次运行已加载的只读目录，点击缓存行先重连所属主机。
- **行与动作**　`RowIdentityRegistry` 用稳定的 `rowKey` 串联草稿、提交、绑定、等待目录和持久记录。归档或删除留下标记，迟到的回复无法恢复旧行。单例菜单捕获含目标、工作区、会话与能力的 `DirectoryActionTarget`，执行前核对所属连接。按需打开的命令上下文由调用者释放。
- **视图**　`treeProjection` 在项目内按家族排序，首屏和剩余数按顶层家族计。完成徽章只影响行尾。`ConversationDirectory` 用 `@tanstack/react-virtual` 展示扁平行，保留焦点、菜单、拖拽与离场行。列表变动时按首个可见行及其像素偏移补偿，主动滚动和定位优先。

详见[目录设计](conversations/sidebar-directory-architecture.md)、[基准与验收结果](conversations/sidebar-directory-perf-results.md)和[目录与系统提醒的分工](conversations/README.md#directory)。

### 2.2 工具与计划

同一会话内的工具行、文件变更和计划卡均按所属消息与调用定位。时间线保留标题卡，点击后按当前评审状态恢复交互区，或优先打开 Markdown 文件。详见[工具投影与计划评审](conversations/README.md#tools)和[视觉规格](../../doc/streaming-visual-spec.md#12-轮次变更卡与计划入口)。

---

## 3. Chip Composer、草稿持久化与秘密隔离

- **草稿与附件分离存储**：`composer/draftPersistence.ts` 将结构化草稿记录与二进制附件分离存入 IndexedDB（`omp-studio-drafts`），300ms 节流落盘并带 `pagehide` 急救槽，支持应用重启恢复。
- **秘密隔离**：草稿落盘前自动剥离临时秘密（`draftSanitize.ts`）；粘贴命中秘密时按需加载上游纯检测器，并用绑定会话的锁芯片承载，绝不把明文秘密写入通用草稿或预览。
- **目标与送达**　[Outbox](../../apps/renderer/src/composer/outbox.ts) 将待发消息绑定到草稿或会话。首次投递通过提交 ID 衔接乐观气泡、回执、目录行和持久记录。切换目标或重连后按[投递身份](conversations/README.md#submission)核对。
- **图片身份守恒**：图片批注与显示标签（`图N` / `ImgN`）在编辑与语言切换时保持原身份，序列化标记仍为 `[图N]` 且读取兼容两种格式。

---

## 4. 预览模式（Preview Mode）隔离原则

- **唯一开关**：`apps/renderer/src/preview/mode.ts` 中的 `PREVIEW_MODE_SWITCH_ENABLED`（发布版为 `false`），仅允许 `preview/` 目录读取（由 `architecture.test.mjs` 守护）。
- **严格互斥**：
  - `preview === true`：所有读表面使用 `apps/renderer/src/preview/` 的静态 fixture 覆盖真实快照；写表面（Composer、终端、审批等）仍走真实 API；`marks === false` 时隐藏所有演示标记。
  - `preview === false`：仅渲染 Host 真值或诚实空态，**严禁在真值为空时回退到 mock**。
- **安全约束**：fixture HTML 仅允许来自本模块静态字符串，严禁对 Host 或用户输入使用 `dangerouslySetInnerHTML`。

---

## 5. 动效、光效与性能档位（L1 / L2 / L3）

- **唯一动效源**：时长与曲线定义在 `styles/tokens.css`（Motion 段），模式定义在 `styles/motion.css`，JS 计时器与 WAAPI 复用 `src/motion.ts` 的同一组数值（由 `scripts/check-renderer-motion.mjs` 强制校验一致）。
- **减弱动效与低配降级**：
  - `data-perf-tier~="L1"` 统一收口减弱动效（过渡为 `0s`，代码不得只依赖 `transitionend` 收尾，必须先查 `motionReduced()`）。
  - `L2` / `L3`（`perf/tiers.css`）逐步关闭光效（`data-light`）与高开销合成层。
- **控件与布局约束**：普通单选下拉统一使用 `AppSelect`（`scripts/check-renderer-selects.mjs` 守护）；宽窄版切换优先使用 `layout/useWideLayout.ts`（ResizeObserver + 24px 回差，跨阈值不重挂 DOM）或 CSS 容器查询。

---

## 6. 国际化与跨进程语言同步

- **动态读取**：所有组件从 `useI18n()` 读取当前语言，helper 显式接收 `resolvedLanguage` / `zh`，禁止在模块加载时固化文案。
- **缓存隔离与释放**：派生菜单、搜索目录与已翻译缓存按语言区分或在切换时失效，旧语言异步请求返回不得覆盖当前语言缓存。
- **跨进程链路**：通过 `studio.locale` / `desktop.language` 同步至 Desktop Main、已运行的 Runtime 与 SSH 远端（在认证与能力协商后同步，旧端未声明能力时不发送）。详见 [国际化指南](../localization.md)。
