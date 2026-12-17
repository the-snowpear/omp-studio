# 对话区内容解析与渲染架构升级技术设计文档（v3.1 实施定稿）

> **阅读提示**　Phase 0–5 已落地。参见[渲染基线与合并验收](conversation-content-baseline.md)和[现行正文读取规则](README.md#content)。

- **版本与状态**：`v3.1`（完成两轮产品体验对齐、业界标杆调研及两轮源码与实验级深度审校，补齐全部契约与门禁细节，Phase 0 → Phase 5 全部具备直接实施条件）
- **适用范围**：OMP Studio 桌面端（Windows / macOS / Linux）与 Web UI 全部 Markdown / 富内容渲染表面（主对话、子代理、工具输出、资源查看器、BTW、Tan、计划评审、文件预览、GitHub/GitLab 详情等）
- **上游基线**：OMP Runtime `v19.5.0`
- **产品视觉基线**：保留 [`streaming-visual-spec.md`](../../../doc/streaming-visual-spec.md) 的品牌视觉语言（主题色系、用户右对齐气泡 + AI 左对齐文档流、折叠工具链、阅读列宽、左侧小地图与滚动跟底体验），在此基础上全面升级内容交付、解析引擎、VS Code 级语法高亮、富媒体表现与现代文档排版质感。
- **双工作树协同**：与桌面响应架构（[`studio-responsiveness-architecture.md`](studio-responsiveness-architecture.md)）在独立 Worktree 并行开发，跨线接口约定与合并顺序见 [`architecture-integration-plan.md`](architecture-integration-plan.md)。

---

## 1. 背景、根因与重构边界

### 1.1 当前四大根因问题（经源码实证）

| 体验痛点 | 现有代码实证根因 |
| --- | --- |
| **多层静默截断且无法恢复** | 截断存在**五道叠加闸门**：`CONVERSATION_LIMITS.TEXT_BLOCK_MAX_BYTES = 256 KiB`（`contracts/conversation.ts:320`）→ Runtime 历史投影（`session-transcript-service.ts:163`）与实时投影（`conversation-live-projector.ts:1141`）→ Host 归档投影（`session-archive-reader.ts:1885`）→ 前端 `ConversationStore`（`conversationStore.ts:23-24`，正文 256 KiB / 工具 64 KiB）→ 历史分页 `768 KiB` 先压整页内容后减条数；此外 `conversation-live-projector.ts:1283` 与 `session-transcript-service.ts:671` 在消息级与块级重复投影 `RichText`/Atoms 且缺乏整帧编码预算，脱敏与图片占位也混用 `truncated: true`（`conversation-sanitizer.ts:131`）。 |
| **大量解析错误与语法冲突** | `markdownBlocks.ts` 手写围栏扫描违背 CommonMark；标准 CommonMark 在中文标点旁加粗/删除线（如 `**「标题」**将……`）直接失效露星号；上游 `math-delimiters.ts` 的 `mathSpanAt` 会将 `$$IMG1$$`/`$$VID2$$`/`$$ATT3$$`/`$$MDL4$$`/`$$SEC5$$` 误判为块级数学公式；默认 `remark-parse` 会先破坏 `\(x\)` 反斜杠并拆碎 `$a*b*c$`；缺少安全 HTML、GFM Alert；`markdown.tsx` 漏接语言归一化且 `lowlight` 在 TSX/Vue/Rust 上着色简陋；表格绘图与 SVG 预览误伤正常内容并输出英文报错。 |
| **流式、收尾与滚动卡顿** | 块从 `pending` 晋升 `frozen` 换 key 重挂；流式结束（`streaming: true → false`）卸载全部流式块并在主线程同步全量重编整篇 HAST（现有 `perf-harness-entry.tsx:278` 与 `scripts/streaming-perf-gate.mjs:308` 均未覆盖 `message.completed` 收尾帧）；`parseFileReference` 放行几乎所有无斜杠行内代码词触发 IPC + `stat` + 500ms 二次重试风暴；表格图表逐块 `new Worker()` 未池化；`vite.config.ts` 将 `katex` 捆在 `mermaid` 大包中。 |
| **样式简陋割裂与安全隐患** | `h1`–`h6` 全为 `14px`；表格 `min-width: max-content` 横向溢出且 `text-align: left` 覆盖 GFM 对齐；代码块缺文件名/折行/折叠/吸顶顶栏，`diff` 块缺整行绿红底色，旧高亮配色大面积标红；暗色模式黑线透明 SVG 易隐身；外网图片在开发态存在提示词注入静默泄密风险，在打包 CSP 下全部变裂图；用户气泡在「带胶囊（纯文本）」与「不带胶囊（Markdown）」间割裂切换。 |

### 1.2 架构边界：保留什么 vs. 重写什么

```mermaid
flowchart LR
  subgraph KEEP["保留：已深度调优的外层对话壳"]
    K1["ConversationEngine / Store 状态机"]
    K2["ConversationVirtualList 虚拟列表"]
    K3["useConversationScroll 跟底与锚定"]
    K4["ConversationMinimap / BatchChain / 过场"]
  end

  subgraph UPGRADE["重写与升级：四层内容链路"]
    U1["Layer 1 · 全帧预算、字段级可恢复引用与公开投影<br/>(Protocol + Runtime + Host + ViewModel)"]
    U2["Layer 2 · 词法优先增量解析引擎与源码映射<br/>(apps/renderer/src/content/)"]
    U3["Layer 3 · 多场景策略 / Shiki Worker / 共享缓存与富媒体调度"]
    U4["Layer 4 · 现代文档排版、吸顶代码块与用户气泡统一 CSS"]
  end

  U1 --> K1
  K1 --> K2
  K2 --> U2
  U2 --> U3
  U2 --> U4
```

**明确不重写**：`ConversationVirtualList.tsx`、`useConversationScroll.ts`、`ConversationMinimap.tsx`、`BatchChain.tsx`、`ConversationPane.tsx` 会话切换过场与 `ConversationStore` 既有事件序列/水位/游标状态机。所有既有滚动防回流成果完整保留。

---

## 2. 已锁定的产品体验规格

以下产品决策作为全部技术与交互设计的验收基线：

1. **按最终展示语义保护正文；清晰区分字段级截断三态与按需展开**
   - 预算裁剪严格按**用户最终看到的展示语义**排序：用户/助手正文、以及 OMP 最终展示为助手正式答复的载荷（`presentation === "reply"` 时的 `toolCall.arguments.content`、`toolResult.data.replies[]`）与常规正文享有同等最高保护优先级，绝不先于普通工具日志被裁掉。
   - 省略信息精确到字段级（同一工具结果的 `output` 与 `data` 可各自独立省略与展开），且清晰区分三种状态：
     - **`deferred`（延迟可展开）**：展示省略体量，提供真实可点击的 **「展开完整内容」** 与 **「在独立窗口查看」**；
     - **`unavailable`（原始数据不可用）**：诚实提示原因（如归档缺失、非文本图片占位），不提供无效展开按钮；
     - **`redacted`（受保护脱敏）**：明确标识内容已按安全策略脱敏，绝不提供恢复入口。
2. **现代技术文档质感 + 中文排版友好 + OMP 原生能力一等公民**
   - 清晰 `H1`–`H6` 字阶与留白、**中文标点友好加粗/斜体/删除线**（消除 `**「结论」**将……`、`~~旧方案（废弃）~~新方案` 露符号）、GFM 5 态提示卡（`NOTE`/`TIP`/`IMPORTANT`/`WARNING`/`CAUTION`）、白名单安全 HTML（`<br>`、`<details>/<summary>`、`<sup>`、`<sub>`、`<kbd>`、`<mark>`、`<u>`，保护非白名单泛型 `<T>` 不被误吃）、表格合理折行 + 尊重对齐 + 一键复制。
   - **LaTeX 数学公式（KaTeX 本地独立拆包）**：支持 `$...$`、`$$...$$`、`\(...\)`、`\[...\]`，既支持公式块一键复制，也支持**划词框选复制自动还原干净 LaTeX 原文**；与 `$$IMGn$$`/`$$SECn$$` 等 OMP 保留令牌彻底隔离零冲突。
   - **OMP 原生能力**：按真实协议能力矩阵渲染内部协议语义胶囊并精准路由；Wire Atoms 全容器生效（`$$SECn$$` 保持字面受保护不解析敏感值）；魔法词仅在允许场景正文生效；Shell 命令块按场景策略支持一键在终端执行；Plan Review 源码偏移与通用批注完整保留。
3. **IDE 级代码高亮 & 全部无错富媒体自动呈现（安全且出错静默回退）**
   - **代码块（Shiki 纯 JS 后台高亮）**：VS Code 同款 TextMate 语法精度、零 WASM、语言按需懒加载、亮/暗主题切换瞬时换色零新高亮计算；**吸顶顶栏（sticky header）** + 语言标 + 文件名 + 复制 + 折行切换 + 超长折叠；`diff` 代码块一等公民整行柔和绿/红增删底色；超大代码块（> 96 KiB）平滑降级纯等宽展示。
   - **SVG / Mermaid / 3D 与图形块**：合法内容默认渲染预览并提供 **「预览 / 源码」** 切换；SVG 支持流式增量绘制与**画布背景切换（跟随主题 / 浅色底 / 棋盘格）**防暗色隐身；出错或不完整时静默回退高亮源码。
   - **数值表格自动图表**：通过常驻池与严格前置门控，合法数值表自动渲染图表并带收起/展开开关；不可绘图或出错时**静默跳过、绝不展示报错文案**。
   - **统一看图浮窗与导出**：复用既有可缩放/拖拽的 `DiagramViewer` 浮窗，统一承接 **Mermaid、SVG 图形与表格自动图表**，新增 **下载 SVG / 导出 PNG（受像素预算保护）**。
   - **图片安全边界**：已签发资源 URL 与受控本地图安全无缝预览；外部 `http(s)` / 协议相对图片（无论 Markdown 还是 HTML `<img>`）**用户点击前零网络请求**，统一渲染为干净克制的 **外链图片卡片**。
4. **精准行内文件链接 & 用户消息一致呈现 & 场景权限隔离**
   - 仅高置信路径/带后缀文件名/行号引用挂文件探测，普通代码词零 Hook 零 IPC。
   - 用户消息无论是否含胶囊均走统一 Markdown + 胶囊混排渲染，气泡内亮/暗高对比度完善，并通过统一源码/选区映射完整保留 RichText 保真复制与 `[图N]` 兼容。
   - 不同 Markdown 表面（含主对话、用户气泡、子代理、工具输出、资源查看器、Plan 评审、文件预览、Forge、静态预览、演示模式）遵循各自 `ContentPolicy`；孤立围栏自愈仅作用于模型生成内容。
5. **流式全语法防抖、非受影响块零重挂载、可验证等价性**
   - 结合 OMP 原生流式防抖与轻量行内预闭合；流式与历史共享同一块级模型，完成态语义与整篇标准解析一致，未受文档级引用影响的已封口块保持 DOM 身份零重挂载，保留逐字落墨（`useStreamingInk`）。

---

## 3. 总体分层架构与仓库约束

### 3.1 端到端数据与渲染流水线

```mermaid
flowchart TD
  subgraph L1["Layer 1 · 全帧预算、字段级引用与公开投影"]
    RT["Runtime session-transcript-service<br/>& conversation-live-projector"]
    AR["Host session-archive-reader<br/>(含执行层输入与访问范围校验)"]
    TB["Shared transcript-budget.ts<br/>(经 npm run protocol:sync 镜像)"]
    RB["session.transcript.readBlock<br/>(字段级 DeferredContentRef + 动态 JSON 帧装填)"]
    RT --> TB
    AR --> TB
    RT --> RB
    AR --> RB
  end

  subgraph L2["Layer 2 · 词法优先增量解析与源码映射 (src/content/)"]
    POL["ContentPolicy (10 类场景策略)"]
    LEX["增量扫描 + 词法优先级<br/>(Code → Escapes/Math/OmpTokens → GFM/CJK → SafeHTML)"]
    DEP["文档级定义表 (引用链接/脚注/容器)<br/>→ 受影响块带定义指纹定向重编"]
    MAP["sourceMap.ts<br/>(5 类坐标映射与选区还原)"]
    AST["Block AST 缓存 (键含命中定义指纹)"]
    POL --> LEX --> DEP --> AST
    LEX --> MAP
  end

  subgraph L3["Layer 3 · 并发调度、Shiki 高亮与共享缓存预算"]
    HL["HighlightPool + Shiki ES Worker<br/>(纯 JS 引擎 + 闭合 syn-* 白名单)"]
    TC["TableChartWorkerPool (静默门控)"]
    GP["GraphicLeasePool 复用<br/>(解析线程与 WebGL 并发解耦)"]
    DV["Unified DiagramViewer + diagramExport<br/>(Mermaid / SVG / Chart + 安全导出)"]
    KX["KaTeX Dedicated Chunk (trust:false + copy-tex)"]
    OR["OmpResourceChip / ImageView / Shared Cache Owners"]
  end

  TB -->|"展示语义优先 + ContentOmissions"| POL
  RB -.->|"展开全文 / 独立窗口"| AST
  AST --> HL
  AST --> TC
  AST --> GP
  AST --> DV
  AST --> KX
  AST --> OR
```

### 3.2 仓库架构约束与落地校验（对齐 `AGENTS.md` 与 `vite.config.ts`）

| 约束项 | 本设计落实方式 |
| --- | --- |
| **输入校验唯一归属（按执行层划分）** | ① 在线 Runtime 路径在 Overlay 的 `conversation-protocol.ts` 做唯一输入校验；② **Host 离线归档回读属于 Host 自有执行服务**，在 `packages/studio-host/src/session-archive-reader.ts` 执行层自行校验输入形状、会话归属、分支/版本与越界范围；③ `packages/studio-protocol/src/contracts/` 纯函数绝不 `throw`，不定义 `validate*Result`/`validate*Event`。 |
| **协议镜像与能力哈希门禁** | 同步命令为 `npm run protocol:sync`（校验 `npm run protocol:sync:check`）。改造 `scripts/sync-studio-protocol.mjs` 将 `transcript-budget.ts` 纯常量与纯函数加入白名单；涉及 `bridge-capabilities.ts` 与 Overlay 改动时必须运行 `npm run test:tooling`、`npm run omp:patches:regen`、递增 `studio.N` 并校验 vendor 子模块干净。 |
| **Renderer 禁止相对导入 Vendor TS** | 通过 `vendor-primitives-plugin.ts` + `tsconfig.app.json` 注册 `@omp-vendor/math-delimiters` 与 `@omp-vendor/markdown-stream` 别名与独立 `.d.ts`，通过 `scripts/architecture.test.mjs`。 |
| **Vite 6 Worker 拆包与 CSP 合规** | ① `apps/renderer/vite.config.ts` 新增 **`worker: { format: "es" }`**（解决 Vite 6 默认 `iife` 遇动态导入报错）；② Shiki 使用 `shiki/core` + `createJavaScriptRegexEngine({ forgiving: true })`（零 WASM，满足 `script-src 'self'`）；③ 将 `katex` 从 `mermaidPackages` 独立拆出为 `"katex"` chunk，新增 `"shiki-core"` chunk；④ 严守 `img-src 'self' data: blob: omp-artifact: omp-file:`。 |
| **动效与国际化门禁** | `content.css` 全部过渡使用 `--dur-*`/`--ease-*`（通过 `scripts/check-renderer-motion.mjs`）；全部新增文案成对写入 `locales/zh.ts` 与 `en.ts`，支持无状态丢失的 `zh → en → zh` 实时切换。 |

---

## 4. 内容交付预算与可恢复性契约（Layer 1）

### 4.1 全局交付不变量与三层独立预算

**全局交付不变量**：**任何跨 Bridge 传输的内容型消息**——包括实时 `conversation.message.delta` / `replace` / `conversation.message.completed` / `conversation.tool.completed`、历史分页 `session.transcript.readPage` 与按需分片 `session.transcript.readBlock`——**在编码封帧前都必须受整条消息 `JSON.stringify` UTF-8 编码字节上限约束**（控制帧硬限 `DEFAULT_MAX_CONTROL_FRAME_BYTES = 1 MiB`，有效载荷目标上限 `PAGE_MAX_BYTES = 768 KiB`），绝不允许任意单条或多块组合击穿帧编解码器。

同步治理已实测发现的重复放大源：
- **消除消息级与块级 `RichText`/Atoms 重复携带**：改造 `conversation-live-projector.ts:1283` 与 `session-transcript-service.ts:671`，消息级仅保留索引型 `atomReferences`（或单处归一化表），不再把大段 `richText` 原文在消息级与每个 `text` 块级重复拷贝两份（避免 400 KiB 正文被放大至 1.23 MiB 直接超帧）。

三层独立预算分工：

| 预算层级 | 作用域与落点 | 策略与收敛保证 |
| --- | --- | --- |
| **1. 实时事件与前端热窗预算** | `conversation-live-projector.ts`（`delta`/`replace`/`message.completed`/`tool.completed`）、`conversationStore.ts`（活窗口） | 实时流式维持有界热窗防 OOM；`conversation.message.completed` 与 `conversation.tool.completed` 封包前均经过**统一编码预算收敛器**（同 `transcript-budget.ts` 展示语义优先级）：若整条完成消息因多块叠加（如 6×200 KiB）超预算，自动将超出部分按字段级转为预览 + `DeferredContentRef`，**原始完整公开投影留在 Runtime 内存直读缓存并异步持久化至 `SessionManager`**，不丢字也不超帧。 |
| **2. 历史分页默认交付预算** | 共享 `transcript-budget.ts`（同时驱动 `session-transcript-service.ts` 与 `session-archive-reader.ts`） | 移除进入分页前过早的 `256 KiB` 文本硬截断；单页 `JSON.stringify` 严格 `<= PAGE_MAX_BYTES (768 KiB)`；保留默认 `limit = 50` 且允许按现有契约向完整 User Turn 边界扩展至 `TRANSCRIPT_LIMIT_MAX = 100`，仅在逼近字节上限时回缩条数或按优先级压缩载荷。 |
| **3. 按需全文分片回读预算** | `session.transcript.readBlock`（Runtime 在线 / Host 离线归档） | 每次分片按**实际 `JSON.stringify(result)` 编码字节**动态装填（默认目标 `384 KiB`，硬上限 `512 KiB` 编码字节，留足帧头与转义余量）；**拒绝过小的 `maxEncodedBytes`（最小下限 `16 KiB`）**，保证每一次成功的非末尾读取都严格推进偏移（`nextOffset > offset`）。 |

### 4.2 自适应分页与极限收敛算法（`transcript-budget.ts`）

针对已验证的全部反例（4×200 KiB 单条多块、49×20 KiB 单轮工具、6×200 KiB 实时完成、以及 2,800 对工具仅身份壳即达 862 KiB），统一预算收敛器严格执行 **展示语义优先 + 5 级可证明收敛**：

1. **展示语义分类（先于协议块类型判定）**：
   - **一级保护（正文与正式答复）**：`user` / `assistant` / `advisor` 的 `text` 块、**`presentation === "reply"` 的 `toolCall.arguments.content`**、**`toolResult.data.replies[]`**；
   - **二级保护（结构与摘要壳）**：工具调用身份（`toolCallId`、`toolName`、`presentation`、`isError`、调用/结果配对与关键摘要字段 `path`/`command`/`summary`/`diffStats`）；
   - **三级可延迟（重型辅助载荷）**：普通工具的 `toolResult.output`、`toolResult.data`（保留 `replies` 后其余字段）、`toolCall.arguments`（非 `reply`）、以及 `thinking` 块。
2. **Step 1 · 向 Turn 边界扩展并按字节截停**：
   - 保留现有 `limit` 默认 `50`、向完整 User Turn 边界扩展至最多 `TRANSCRIPT_LIMIT_MAX = 100` 的行为，避免拆散正常完整工具链；
   - 从 `endExclusive` 向前累加实测字节，一旦再纳入更早轮次会超过 `PAGE_MAX_BYTES`，立即停在当前 Turn 边界并置 `hasMoreBefore = true`。
3. **Step 2 · 单 Turn 超限时动态按剩余预算压缩三级载荷**：
   - 计算保留一级正文与二级结构壳后的剩余预算 `remainingForAux`；
   - **按剩余预算动态分摊配额**（即使每块仅 20 KiB，如 49×20 KiB 场景，也会平滑压至 `perBlockCap`），保留结构化摘要骨架并为每个被省略字段签发字段级 `ContentOmissions[part]`。
4. **Step 3 · 极端超大单 Turn 或单消息结构元数据超限（如 2,800 对工具仅壳超 768 KiB）**：
   - 允许在 Turn 内部按 item 边界拆分历史分页并签发 `olderCursor`；
   - 若**单条消息自身包含数千工具块导致仅元数据壳即超 `PAGE_MAX_BYTES`**，**将单消息内部结构续读与历史翻页彻底分离**（避免被 `conversationStore.ts:374` 按 `itemId` 去重丢弃）：`olderCursor` 继续专责跨消息历史翻页；单消息内部挂载独立 `contentCursor`，后续拉取的结构块原地合并进原 `itemId` 的内容列表，完整保持原始消息 ID、工具配对关系与虚拟列表行身份。
5. **Step 4 · 极端一级正文超预算（如 4×200 KiB 正文块或单条超 640 KiB）**：
   - 按各正文块体积比例分配内联预览配额，优先在安全行/围栏边界截取；**遇到超大无换行单行文本时允许退回 UTF-8 安全标量字符边界**（绝不切碎中文/Emoji 代理对），并签发字段级 `deferred` 引用。
6. **Step 5 · 实际序列化字节终验**：
   - 以 `utf8ByteLength(JSON.stringify(envelope)) <= maxEnvelopeBytes` 终验；若因 JSON 转义仍略超，则按上述逆序做确定性二分收紧直至严格达标。

### 4.3 字段级省略契约、`DeferredContentRef` 生命周期与错误码对齐

#### 4.3.1 字段级判别联合（解决单 `toolResult` 同时省略 `output` 与 `data`）

```ts
export type ContentPart = "text" | "thinking" | "arguments" | "output" | "data";

export type UnavailableReason = "binary_image" | "source_missing" | "evicted" | "unsupported";

export interface DeferredContentRef {
  /** 不透明引用令牌：绑定数据源身份（runtime/archive）、sessionId、可选 childSessionId/agentId、entryId、part 与公开投影种类 */
  readonly ref: string;
  /** 公开脱敏投影版本指纹（由内容摘要与记录身份构成），分片续读期间强校验 */
  readonly version: string;
  /** 该字段完整公开投影（脱敏后）的 UTF-8 总字节数 */
  readonly totalBytes: number;
  readonly part: ContentPart;
  readonly source: "runtime" | "archive";
}

export type ContentOmission =
  | { readonly state: "deferred"; readonly ref: DeferredContentRef }
  | { readonly state: "unavailable"; readonly reason: UnavailableReason; readonly ref?: never }
  | { readonly state: "redacted"; readonly ref?: never };

export type ContentOmissions = Partial<Record<ContentPart, ContentOmission>>;

// ConversationContentBlock 新增可选字段：
//   omissions?: ContentOmissions;
// 保留旧 truncated?: boolean 以便向后兼容旧端/旧 UI，但新版前端以 omissions 为唯一权威来源。
```

> **类型级安全不变量**：`state: "redacted"` 与 `state: "unavailable"` 在类型定义上**根本不能携带 `ref`**，从编译期彻底杜绝受保护字段或已丢失内容被错误签发恢复入口。

#### 4.3.2 `DeferredContentRef` 全生命周期与跨数据源闭环

```text
原始记录 (SessionManager 内存 / JSONL 归档 / Tool 执行完成结果)
   ↓  经 conversation-sanitizer 产出公开脱敏投影
确认内容可读取（在 Runtime 内存直读缓存中钉住，或在归档文件中可定位）
   ↓  签发带 source + scope + version 的字段级 DeferredContentRef
前端展示省略栏 → 点击展开 / 独立窗口分片续读（每次推进 nextOffset > offset）
   ↓  当发生真正分支切换、记录重写、会话删除、或数据源切换时
旧引用失效（返回 CURSOR_STALE / UNAVAILABLE）→ 前端或 Host 按当前数据源重新定位并签发新引用
```

明确覆盖四类边界场景：
1. **完成事件先于落盘（`agent-session.ts:6061` → `6121` 异步持久化竞态）与 `DeferredProjectionStore` 三态治理**：
   - Runtime 在 `conversation.message.completed` 及拥有独立完成生命周期的 **`conversation.tool.completed`** 发出前，将已签发 `ref` 对应的完整**公开脱敏投影**写入直读槽（`DeferredProjectionStore`，常规软上限 32 MiB），并显式区分三种槽位生命周期：
     - **`pending`（尚未确认落盘）**：不允许普通 LRU 淘汰；若多条未落盘大消息或单份公开投影本身超过 32 MiB 导致容量紧张，采用有界等待持久化确认、背压或受控会话临时文件溢出（随会话关闭清理），绝不无限钉住内存；
     - **`persisted`（已确认可从持久化记录恢复）**：允许普通 LRU 回收，回收后自动回退读盘；
     - **`unavailable`（持久化失败且无法继续保留）**：明确返回 `UNAVAILABLE` 通知前端，不静默卡死。
   - 用户在事件刚抵达的毫秒内点击「展开完整内容」，`session.transcript.readBlock` 直接命中 `pending`/`persisted` 内存投影或已落盘记录，**零落盘竞态失败**。
2. **同一分支追加新消息 vs. 真正切换分支/重写**：
   - `ref` 与 `version` 绑定**不可变历史记录身份（`entryId` + 内容摘要）与分支祖先关系**，而不裸绑每次新消息都会变动的当前 `branchLeafId`；
   - 因此**同一分支继续正常对话追加新消息时，前文已签发的引用持续有效**；只有真正切换至不含该 `entryId` 的其他分支、执行 rewind/drop/压缩改写该记录、或目标会话/Runtime 代次失效时才拒绝读取。
3. **跨数据源切换（Runtime 断连 / 独立 Host 重连退回离线）与旧 Runtime 兼容**：
   - **禁止跨数据源复用不透明令牌**：Runtime 签发的 `source: "runtime"` 引用不可直接发给 Host Archive 解码；当独立 Host 重建或 `authorityEpoch` 变更时，亦视为数据源切换触发当前展开/分片读者的失效重定位；
   - 当 Runtime 断开、独立 Host 崩溃重连或为旧版 Runtime（仅返回旧 `truncated: true` 无 `omissions`）时，Host Facade（`facade/history.ts`）或前端通过 `relocate` 模式重新定位（由当前权威数据源执行公开脱敏投影并签发新的有效引用后再分片返回；若内容版本已变则从 offset `0` 重读），形成完整闭环；
   - 通道调度上，`session.transcript.readPage` 与 `session.transcript.readBlock` 均归属桌面独立 Host 的**大流量数据面**（受分块限流约束，永远让路取消/审批/停止控制槽）。
4. **子代理会话隔离**：
   - `SessionTranscriptReadBlockInput` 显式区分 `sessionId`（父会话）、可选 `agentId` 与可选 `childSessionId`，确保子代理延迟块只能在其自身归属范围内读取，不与父会话 `itemId` 串扰。

#### 4.3.3 协议入参、动态帧装填与现有错误码对齐

```ts
export const READ_BLOCK_MIN_ENCODED_BYTES = 16 * 1024;
export const READ_BLOCK_DEFAULT_ENCODED_BYTES = 384 * 1024;
export const READ_BLOCK_MAX_ENCODED_BYTES = 512 * 1024;

export interface SessionTranscriptReadBlockBase {
  readonly sessionId: SessionId;
  readonly agentId?: AgentId;
  readonly childSessionId?: SessionId;
  readonly offset?: number;
  /** 期望编码后最大字节，必须在 [16 KiB, 512 KiB] 区间内，否则直接 INVALID_ARGUMENT */
  readonly maxEncodedBytes?: number;
}

/** 方式 A：正常展开与分片续读（凭当前数据源签发的不透明引用 + 版本） */
export interface SessionTranscriptReadBlockByRef extends SessionTranscriptReadBlockBase {
  readonly ref: string;
  readonly version: string;
  readonly relocate?: never;
}

/** 方式 B：旧 Runtime 仅含 truncated:true 或断连跨数据源恢复时的归档重新定位（由 Host 校验后签发新 ref） */
export interface SessionTranscriptReadBlockByRelocate extends SessionTranscriptReadBlockBase {
  readonly relocate: {
    readonly itemId: string;
    readonly blockIndex?: number;
    readonly toolCallId?: string;
    readonly part: ContentPart;
  };
  readonly ref?: never;
  readonly version?: never;
}

export type SessionTranscriptReadBlockInput =
  | SessionTranscriptReadBlockByRef
  | SessionTranscriptReadBlockByRelocate;

export interface SessionTranscriptReadBlockResult {
  /** 当前数据源签发（或重新定位后签发）的有效引用与版本，供后续分片继续使用 */
  readonly ref: string;
  readonly version: string;
  readonly source: "runtime" | "archive";
  readonly part: ContentPart;
  readonly text: string;
  readonly offset: number;
  readonly totalBytes: number;
  readonly nextOffset?: number;
  readonly truncated: boolean;
  /** 若重定位后发现内容版本已变化，强制从 offset 0 重读，防止拼接两个不同版本的内容 */
  readonly restartedFromZero?: true;
}
```

- **严格对齐现有错误码（不凭空发明未签约错误码）**：复用 `packages/studio-protocol/src/contracts/protocol.ts:140` 的 `StudioErrorCode` 与 `packages/client-contract/src/operations.ts:1145` 的 `ClientErrorCode`：
  - 引用过期 / 版本冲突 / 分支切换失效 → `StudioErrorCode: "CURSOR_STALE"`（或 `"STATE_VERSION_CONFLICT"`），`details: { reason: "ref_version_mismatch" | "branch_changed" | "source_switched" }`；
  - 记录不存在 / 已清理 / 不可用 → Host 映射为 `ClientErrorCode: "UNAVAILABLE"`（Runtime 返回 `"INVALID_ARGUMENT"` 或 `"CURSOR_STALE"` 附 `details.reason: "block_unavailable"`）；
  - 参数越界 / `maxEncodedBytes < 16 KiB` / 越权访问其他会话归档 → `"INVALID_ARGUMENT"`；
  - 旧 Runtime 未声明 `"session.transcript.readBlock"` 能力 → Facade 静默走 Host Archive 重新定位与签发，不向旧端发送未知命令。

---

## 5. 增量解析正确性、语法优先级与文档级依赖（Layer 2）

### 5.1 严格的词法与语法处理优先级

在 **micromark 词法/语法扩展阶段** 强制执行以下精确层级与边界规则：

```mermaid
flowchart TD
  P1["1. 代码围栏 / 行内代码反引号<br/>(内部原样保护，任何后续规则不得穿透)"]
  P2["2. 转义与 OMP 保留令牌 / 胶囊锚点<br/>($$IMGn$$ / $$VIDn$$ / $$ATTn$$ / $$MDLn$$ / $$SECn$$ / @s: / UserChip 锚点)<br/>先于数学定界消费；$$SECn$$ 严格保留字面不解析敏感值"]
  P3["3. 数学公式词法扩展 (micromarkOmpMath)<br/>在普通反斜杠转义之前识别未转义的 \\( \\) / \\[ \\] 与 $ / $$；<br/>遵循单/双反斜杠计数规则，完整保护公式内 * _ ^ (如 $a*b*c$)"]
  P4["4. CommonMark + GFM + CJK 标点友好强调/删除线<br/>(remark-parse + remark-gfm + remark-cjk-friendly + strikethrough + GFM Alerts)"]
  P5["5. 白名单安全 HTML 结构解析 + 行内展示增强<br/>(白名单安全标签结构化，非白名单泛型 <T> 还原纯文本；OMP 协议 URI / 魔法词)"]
  P1 --> P2 --> P3 --> P4 --> P5
```

重点词法边界用例（全部纳入 Phase 3 强制单测）：
1. **单/双反斜杠与数学定界优先级**：
   - `\(x + y\)`（偶数 `0` 个前导 `\`）→ 行内数学公式 `x + y`；
   - `\\(x + y\)`（奇数 `1` 个前导 `\` 转义了 `\`，实为字面 `\` 紧接 `(`）→ 字面文本 `\(x + y)`（不进入数学模式）；
   - `\\\(x + y\)`（前 `\\` 为字面 `\`，后 `\(` 未被转义）→ 字面 `\` + 行内数学公式 `x + y`；
   - `\$100` → 字面 `$100`；`$a*b*c$` → 行内数学公式 `a*b*c`（不被拆成 `<em>b</em>`）。
2. **OMP 保留令牌免疫数学定界**：
   - `$$IMG1$$`、`$$VID2$$`、`$$ATT3$$`、`$$MDL4$$`、`$$SEC5$$` 均在词法层第 2 级优先消费，绝不被 `mathSpanAt` 判定为块级公式；其中 `$$SECn$$` 按上游规范保持受保护字面占位，绝不自行解析或暴露敏感值。
3. **安全 HTML 与代码泛型 `<T>` 共存**：
   - 仅对白名单标签集合（`<br>`、`<details>`、`<summary>`、`<sup>`、`<sub>`、`<kbd>`、`<mark>`、`<u>`、受限 `<img src alt width height>`）执行结构化解析与属性净化，任何非白名单标签及未加反引号的泛型如 `Array<string>`、`Result<T>` 一律安全保留为纯文本。

### 5.2 带有限回溯的增量引擎、引用链接方案 A 与文档级脚注管理

针对实际测试确认的 `remark-parse` + `remark-gfm` 行为：① 缺少定义时单独的 `[title][docs]` 与 `see[^a]` 只产普通文本；② 脚注具备跨块全局编号、多次引用回跳与单一尾注区语义（若逐块各自追加脚注定义，会导致编号全为 `1`、出现多个重复尾注区与重复 DOM ID）。

因此明确**引用链接走方案 A，脚注单独走文档级统一管理**：

```mermaid
flowchart TD
  SRC["原始 Markdown 源码"] --> SCAN["blockScanner.ts<br/>增量扫描 + 提取 DocumentDefinitions"]
  SCAN --> PRE["已稳定前缀块<br/>(无依赖变化 → 保持稳定 blockKey)"]
  SCAN --> DIRTY["受引用定义/容器回溯影响的块<br/>(仅定向重新解析)"]
  SCAN --> TAIL["活跃尾块<br/>(叠加流式稳态预闭合)"]
  DEF["DocumentDefinitions<br/>• links (引用链接定义)<br/>• footnotes + footnoteOrder + backReferences"] --> SCAN
  DEF -->|"引用链接：将命中的 links 指纹写入缓存键"| CACHE["Block AST 缓存<br/>key = blockHash + grammarFlags + matchedLinkDefHash"]
  PRE --> CACHE
  DIRTY --> PARSE["单块编译器 (blockParser.ts)<br/>引用链接块附带命中的 links 定义解析并剥离定义节点；<br/>脚注标记保留全局标签，渲染期查 footnoteOrder 编号"]
  TAIL --> PARSE
  CACHE --> RENDER["统一 React 渲染 (hastRenderer.tsx)"]
  PARSE --> RENDER
  DEF -->|"整个 ContentView 底部仅渲染一次尾注区<br/>(独立消息 DOM ID 命名空间 + 脚注内嵌套链接定义解析)"| FOOT["UnifiedFootnotesSection"]
```

四项核心设计约束：
1. **引用链接方案 A（防跨文档串链）与文档级脚注管理**：
   - **普通块（99%）**：`matchedLinkDefHash = ""`，直接命中共享纯块缓存；
   - **含引用链接 `[title][docs]` 的块**：扫描器快速索引引用标签集，将**命中的 `links` 定义内容哈希**拼入缓存键 `matchedLinkDefHash`，单块编译末尾附带命中定义行后剔除定义节点，100% 复用标准解析且绝不跨文档串链；
   - **脚注（`[^a]`）文档级统一管理**：`DocumentDefinitions` 维护 `footnotes`、`footnoteOrder`（全局首次出现顺序）与 `backReferences`（同一脚注多次引用回跳列表）；单块内仅渲染带全局序号与**消息级独立 DOM ID 命名空间**（如 `fn-${docId}-${id}`）的脚注上标；整个 `ContentView` 底部**统一渲染唯一尾注区**，且编译每条脚注正文时同步传入 `DocumentDefinitions.links` 以支持脚注内嵌套引用链接！
2. **稳定块身份与有限局部回溯**：`blockKey` 与数组下标解耦，支持块在松散列表延续、跨段 `<details>` 闭合或后置引用出现时的定向替换/合并/拆分；未受影响的已封口块保持原 DOM 身份零重挂载。
3. **生产零多余全篇重编**：完成态与整篇标准解析的语义等价性**作为自动化测试集的强制回归基准**；生产环境中，普通追加式回复在 `streaming: true → false` 时**只在原地封口活跃尾块（及罕见的依赖脏块），绝不在主线程对整篇长文档重跑全量 Markdown 编译**！
4. **流式双层防抖自愈受策略门控**：活跃尾块叠加 `@omp-vendor/markdown-stream`（`endsInsideOpenFence`、`holdPartialTableRow`、`speculativeStreamingSource`）与轻量 `streamHeal.ts`（预闭合 `**`、`*`、`~~`、`` ` ``）；孤立闭合围栏自愈（`repairOrphanClosingFence`）仅在 `ContentPolicy.repairOrphanFences === true`（模型输出）时生效。

---

## 6. 原始源码、展示内容与选区映射（`sourceMap.ts`）

新增独立模块 **`apps/renderer/src/content/sourceMap.ts`**，完整统一管理 **五类坐标映射**，彻底取代 `UserMessageBody.tsx:143` 的扁平子元素假设：

1. **原始源码 ↔ 流式临时展示源码**：记录 `streamHeal` / `holdPartialTableRow` / `speculativeStreamingSource` 产生的区间增量偏移，保证流式临时字符绝不污染持久源码坐标。
2. **原始源码 ↔ 块级区间**：`blockScanner` 为每个 `ScannedBlock` 记录精确 UTF-16 `sourceStart` / `sourceEnd`，在 `ContentPolicy.sourceOffsets === true`（如 Plan Review）时透传 `data-source-start` / `data-source-end`。
3. **块级区间 ↔ 块内 AST 节点位置**：保留 `remark-parse` 节点 `position` 并叠加块起点偏移，支撑章节定位与行级批注。
4. **RichText 胶囊锚点映射（支撑 `UserContentView` 混排与保真复制）**：`UserContentView` 将 `ComposerDoc` 序列化为带唯一词法胶囊锚点的 Markdown 源码，在渲染的每个 `<UserCapsule>` 挂载 `data-composer-node` 与原始节点索引，即使胶囊嵌套在列表、引用、标题或段落中，复制时仍保持整枚胶囊原子性与 `[图N]` 标记兼容。
5. **DOM Selection Range ↔ 原始文本区间映射**：针对渲染 DOM 文本与原始 Markdown 的差异——**反斜杠转义、HTML 字符实体（`&amp;`/`&lt;`）、CRLF/LF 归一化、以及 UTF-16 代理对（Emoji/生僻汉字）**——提供安全的选区归一化提取器，统一协同普通正文复制、用户消息 `ComposerDoc` 切片还原与 KaTeX `copy-tex`（读取 `annotation[encoding="application/x-tex"]` 还原 `$...$` / `$$...$$`）。

---

## 7. 多场景交互权限、Shiki 高亮、协议矩阵与资源生命周期（Layer 3 & Layer 4）

### 7.1 多场景内容渲染策略（`apps/renderer/src/content/policy.ts`，Phase 3 同步落地）

为防止工具输出、资源正文或外部 GitHub/GitLab 文本意外继承主对话权限，定义 10 类显式 `ContentPolicy` 预设，并**在 Phase 3 切换 `markdown.tsx` 门面时一次性完成全部调用点权限映射**（Phase 5 仅复核与清理）：

| 渲染场景 Preset | 行内文件探测 | 终端一键执行 | 内部资源胶囊 | 孤立围栏自愈 | 魔法词 | 源码偏移 | 外网图片 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `main-conversation`（主对话 AI） | 高置信按需 | 满足现有终端条件 | 允许 | 允许 | 允许 | 关闭 | 安全卡片 |
| `user-message`（用户消息气泡） | 高置信按需 | **关闭** | 允许 | **关闭** | 允许 | 关闭 | 安全卡片 |
| `subagent`（子代理 / BTW / Tan） | 按目标工作区 | 按上下文权限 | 按目标路由 | 允许 | 允许 | 关闭 | 安全卡片 |
| `tool-output`（工具输出 Markdown） | 受限/按需 | **关闭** | 允许（只读） | **关闭** | **关闭** | 关闭 | 安全卡片 |
| `resource-viewer`（资源/日志查看器） | 受限/按需 | **关闭** | 允许（只读） | **关闭** | **关闭** | 关闭 | 安全卡片 |
| `plan-review`（计划评审） | 高置信按需 | **关闭** | 允许 | **关闭** | **关闭** | **开启** | 安全卡片 |
| `file-preview`（本地 `.md` 文件预览） | 相对当前文件 | **默认关闭** | 按需 | **关闭** | **关闭** | 关闭 | 安全卡片 |
| `forge-content`（GitHub / GitLab 正文） | 受限/关闭 | **关闭** | 受限 | **关闭** | **关闭** | 关闭 | 安全卡片 |
| `static-preview`（历史引用卡片） | **关闭** | **关闭** | **关闭** | **关闭** | **关闭** | 关闭 | 安全卡片 |
| `demo-preview`（预览模式 Fixture） | Fixture | 仅本地演示 | Fixture | 允许 | 允许 | 按演示项 | 安全卡片 |

### 7.2 Shiki 纯 JS 后台高亮引擎与 Vite 6 ES Worker 构建

- **Vite 6 ES Worker 与独立拆包**：`apps/renderer/vite.config.ts` 新增 `worker: { format: "es" }`，并独立拆分 `"shiki-core"` 与 `"katex"`（彻底从 `mermaidPackages` 剥离 `katex`）；各语言语法 `@shikijs/langs/<id>` 通过显式动态映射按需懒加载。
- **纯 JS 正则引擎（零 WASM / CSP 合规）**：`apps/renderer/src/highlight/shikiEngine.ts` 在 `highlight.worker.ts` 内单例运行 `createHighlighterCore` + `createJavaScriptRegexEngine({ forgiving: true })`，完全满足 `script-src 'self'`。
- **语义 Token 白名单（零 HTML 跨线程 + 亮/暗切换零重算）**：
  - `ompSemanticTheme.ts` 将 TextMate scope 映射至闭合白名单的 19 个 `syn-*` 类名，Worker 仍只输出既有 `HighlightToken[]` 并由 `protocol.ts` 的 `measureTokens`/`validateTokens` 强校验；
  - 亮/暗切换仅更新 `tokens.css` 的 `--syn-*` 变量，**零新增 Worker 任务、零缓存失效**；
  - **显式保留既有输入预算护栏**：保留 `highlight/protocol.ts:1` 与 `highlight/pool.ts:45` 的 **`HIGHLIGHT_MAX_UNITS = 96 * 1024`（98,304 个 UTF-16 代码单元，按 `code.length` 计量）** 上限；超过上限的超大代码块优雅保持清晰等宽纯文本（完整保留吸顶顶栏、折行、折叠与复制），避免超大单块拖垮 Worker 或内存；
  - 流式开放围栏仅对 `<= 16 KiB` 按 `180ms` 节流异步着色；`diff` 代码块提供整行柔和绿/红/紫增删底色。

### 7.3 真实 OMP 内部协议能力矩阵（`OmpResourceChip.tsx`）

严格对照 `omp-patch/overlay/packages/coding-agent/src/studio/resources-protocol.ts:29` 明确各协议实际后端与降级行为：

| 协议 | 真实后端服务 / 路由入口 | 离线 / 无能力降级 | 点击交互目标 |
| --- | --- | --- | --- |
| `local://<path>` | 在线走 `resource.read` / `LocalFilesPane`；工作区相对文件回退文件查看器 | 离线不可达时提示并支持复制 URI | 文本/代码开「本地文件」；日志开资源查看器 |
| `artifact://<id>` | `resource.read`（仅 `artifact://\d+`） | 离线或已清理提示 `unavailable` | 右侧「资源/日志查看器」(`spill-output`) |
| `omp://<path>` | `resource.read`（OMP 内置文档） | 离线禁用打开并提示需连接 Runtime | 右侧「资源查看器」按 Markdown 渲染 |
| `attachment://<id>` | `resource.read`（图片或文本分页） | 离线提示不可读 | 右侧「资源查看器」附件预览 |
| `conflict://<id>` | `resource.read` | 离线提示冲突已过期 | 右侧「资源查看器」冲突对比 |
| `git://<ref>` / `mr://<path>` | `resource.read`（MR 联动 `gitlab-service`） | 离线支持复制引用或提示需在线 | 右侧「资源查看器」/ Forge 面板 |
| `proc://<job>` | `resource.read` / 后台作业面板 | 离线提示作业已结束 | 右侧「资源查看器」/ 后台任务面板 |
| `session://<id>` | `resource.read` + Host `session-catalog` | 冷会话仍可通过 Host 目录定位 | 跳转/预览历史会话 |
| `agent://<id>` | **不走 `resource.read`**；走 `onInspectSubagent` / `agent.get` | 历史会话只读查看归档，缺失则禁用提示 | 打开子代理详情面板 |
| `skill://<name>` | **不走 `resource.read`**；走 `skills.get` / `session.skills.list` | 冷会话仍从 Host `skills.get` 解析 | 打开 Skill 抽屉或 `SKILL.md` 文件查看器 |
| `pr://<ref>` / `issue://<ref>` | **不走 `resource.read`**；走 Desktop `github-service`/`gitlab-service` 或外链 | 无 Forge 凭证时展示安全外链卡片 | 打开 Forge 详情或在浏览器打开 |
| 扩展注册协议 | `extensions.links.activate`（`ExtensionAwareLink`） | 扩展未启用/离线时降级只读胶囊 | 交由已注册扩展处理 |

### 7.4 富媒体调度、共享内存预算治理、图片路由与统一看图导出

1. **复用既有并发调度与解析/GPU 解耦**：
   - 直接复用 `HighlightPool`、`GraphicLeasePool`、`MermaidQueue`、`RenderCache`；
   - 表格图表使用单常驻轻量 `tableChartPool.ts`（30s 空闲回收 + 2s 超时熔断 + 严格前置门控 + 静默错误吞并）；
   - 3D 图形区分后台解析 Worker 与 WebGL GPU 并发实例，存活 GPU 实例**严格受 `GraphicLeasePool`（上限 2）限制**。
2. **Renderer 级共享缓存预算与真实淘汰责任**（明确 `rendererResources.ts` 仅负责诊断观测，不执行淘汰）：
   - 所有内容缓存均以 **Renderer 单例共享 LRU**（而非每个 `ConversationStore` 各自一份！）由各自缓存所有者执行淘汰，并向 `rendererResources.ts` 注册观测计数：
     - 共享 `Block AST Cache`：`<= 12 MiB` / `512` 块；
     - 共享 `HighlightPool Token Cache`：`<= 8 MiB` / `128` 项；
     - 共享 `TableChart SVG Cache`：`<= 4 MiB` / `64` 项；
     - 共享 `Graphic Cache`：沿用既有 `<= 32 MiB` / `12` 项；
     - **共享 `ExpandedBlocksCache`（跨所有会话统一管理）**：全局 `<= 16 MiB` LRU（防止 10 个后台会话各占 16 MiB 飙到 160 MiB！），**当前可见会话的已展开块优先级最高，后台会话优先淘汰**；单块超过内联展示阈值（`256 KiB`）直接引导进入独立分页只读查看器，不常驻主对话 DOM。
3. **图片 URL 分流与零外网自动请求（`ImageView.tsx`）**：
   - **已签发安全资源 URL**（`omp-file:`、`omp-artifact:`、`blob:`、安全内联 `data:image/(png|jpeg|webp|gif|avif)`）：**直接渲染 `<img>`**，不再重复送进 `LocalFileImage` 当作普通工作区文件路径解析！
   - **原始工作区/本地文件路径**（相对路径、绝对路径、`file://`）：交由既有 **`LocalFileImage`**（`apps/renderer/src/files/fileLinks.tsx:282`）执行授权打开、URL 签发与卸载释放；
   - **`attachment://`**：经会话附件受控通道解析预览；
   - **外部 `http://`、`https://` 及协议相对 `//` URL**（同时覆盖 Markdown 图片、白名单 HTML `<img>` 与相关富媒体入口）：用户主动点击前**零网络请求**，统一渲染为 `ExternalImageCard`。
4. **KaTeX 安全护栏**：强制 `trust: false`、`maxExpand: 1000`、`maxSize: 100`、`strict: false`、`throwOnError: false`、`output: "htmlAndMathml"`。
5. **统一 `DiagramViewer` 与安全导出（`diagramExport.ts`）**：
   - 泛化 `DiagramPanelDescriptor` 支持 `kind?: "mermaid" | "svg" | "chart"` 与 `title?: string`，让 Mermaid、SVG 与表格自动图表共用缩放/拖拽浮窗；
   - SVG 预览顶栏提供画布底色切换（`跟随主题` / `浅色画布` / `棋盘格`）防暗色隐身；
   - SVG 导出输出经 `validateSvgFigure` + `prepareSvg` 净化的完整内容；PNG 2× 导出设置硬像素上限（单边 `<= 4096 px` 且总像素 `<= 16_777_216 px`，超出自动等比缩放）。
6. **高置信行内文件链接 & 探测队列止血**：
   - `fileTypes.ts` 新增 `isLikelyInlineFileReference(raw)`（普通代码标识符零 Hook 零 IPC）；
   - `pathResolution.ts` 取消 `missing` 无条件 500ms 二次自动重试，增设 15s 有界短时负缓存（文件变更事件立即失效、hover/focus 实时刷新）。

### 7.5 现代技术文档排版与视觉精修规格（`content.css` + `tokens.css`）

| 元素 | 新版视觉规格 |
| --- | --- |
| **标题层级 `H1`–`H6`** | 遵循 `--output-font-scale`：`H1` `1.38em` + 底分割线、`H2` `1.22em`、`H3` `1.08em`、`H4` `1em` semibold、`H5/H6` `0.93em` `--text-2`；上松下紧。 |
| **吸顶代码块 & `diff` 块** | 头部 `32px` 采用 `position: sticky; top: 0`（`.code-block` 与内容祖先容器使用 `overflow-x: clip` 保护横向溢出且不破坏吸顶）；语言标 + 文件名 + 换行/折叠/运行[按策略]/复制；`tokens.css` 新增 `--syn-*` 语义色（WCAG AA）；超 40 行柔和渐隐可展开；`diff` 块增/删/hunk 整行柔和绿/红/紫底色。 |
| **表格与自动图表** | 圆角 `--r-8`，常规列自然折行（仅列数 > 5 或宽代码时横向滚动），**移除 `text-align: left` 全局覆盖**尊重 GFM 对齐；悬浮复制条（Markdown / TSV）；下方自动展示无错图表并带折叠、放大看图、下载 SVG/PNG。 |
| **Callout / `<details>` / 公式 / 胶囊 / 外链图卡** | 5 色半透明 Callout；卡片式 `<details>`（动效用 `--dur-fast`/`--ease`）；块公式居中独立横向滚动；`<kbd>` 轻键帽、`<mark>` 柔和琥珀；OMP 协议胶囊轻量柔底 + 协议小图标；`ExternalImageCard` 防裂图卡片；用户气泡 `.ev-user .ev-body` 补齐全 Markdown 元素亮/暗高对比度覆盖。 |

---

## 8. 完整文件规划清单

### 8.1 协议、镜像脚本、Runtime Overlay 与 Host / Desktop 层（Layer 1）

| 动作 | 文件路径 | 职责说明 |
| --- | --- | --- |
| **新增** | `packages/studio-protocol/src/contracts/transcript-budget.ts` | 纯函数共享模块：展示语义优先的 5 级自适应分页、实时完成消息整帧预算收敛、动态工具载荷配额、Turn/单消息结构续页与序列化终验。绝不 `throw`。 |
| **修改** | `packages/studio-protocol/src/contracts/conversation.ts` | 定义 `ContentPart`、`UnavailableReason`、`DeferredContentRef`、`ContentOmission`、`ContentOmissions`、`SessionTranscriptReadBlockInput`/`Result`、三层预算与最小分片常量；扩展 `ConversationContentBlock.omissions`。 |
| **修改** | `packages/studio-protocol/src/contracts/commands.ts`、`packages/studio-protocol/src/index.ts` | 注册 `session.transcript.readBlock` 读操作契约并导出 `transcript-budget.ts`。 |
| **修改** | `packages/client-contract/src/operations.ts` | 在 `QueryInputMap`/`QueryResultMap` 注册 `"session.transcript.readBlock"`（复用既有 `ClientErrorCode`）。 |
| **修改** | `scripts/sync-studio-protocol.mjs` | 将 `transcript-budget.ts` 纯常量与纯函数加入镜像白名单，通过 `npm run protocol:sync` 与 `protocol:sync:check` 验证。 |
| **生成** | `omp-patch/overlay/packages/coding-agent/src/studio/generated/contracts/*` | 由 `npm run protocol:sync` 自动生成（不手改）。 |
| **修改** | `omp-patch/overlay/packages/coding-agent/src/studio/{bridge-capabilities,bridge-protocol,bridge-dispatcher,bridge-server,command-arbiter}.ts` | 声明并路由 `"session.transcript.readBlock"` 能力与读并发仲裁（同步跑 `npm run test:tooling`、`omp:patches:regen` 并递增 `studio.N`）。 |
| **修改** | `omp-patch/overlay/packages/coding-agent/src/studio/conversation-protocol.ts` | 同步块字段与 `ContentOmissions`；实现在线路径唯一输入校验 `parseSessionTranscriptReadBlockInput`（含 `maxEncodedBytes` 最小下限校验）。 |
| **新增** | `omp-patch/overlay/packages/coding-agent/src/studio/services/deferred-projection-store.ts` | Runtime 有界公开投影直读槽（32 MiB LRU），承接 `message.completed` / `tool.completed` 落盘前竞态与字段级 `ref` 查询，严格遵守脱敏与分支失效规则。 |
| **修改** | `omp-patch/overlay/packages/coding-agent/src/studio/services/{conversation-sanitizer,conversation-live-projector,session-transcript-service}.ts` | 清晰分离脱敏（`redacted`）与体积延迟（`deferred`）；消除消息/块双层重复大 `RichText`；移除进入分页前过早的 256 KiB 硬截断；实时完成事件与历史分页统一受整帧预算收敛器保护；签发字段级 `DeferredContentRef` 并实现动态 JSON 帧装填 `readBlock()`。 |
| **修改** | `packages/studio-host/src/{session-archive-reader,bridge-client,command-arbiter}.ts` | 接入共享 `transcript-budget.ts`；实现带**执行层输入与访问范围校验**的离线重新定位/签发/分片 `readBlock()`；透传在线 Bridge 调用。 |
| **修改** | `packages/host-client-api/src/facade/history.ts`、`apps/desktop/src/host-composition.ts` | 路由 `"session.transcript.readBlock"`（能力协商优先在线 Runtime；断连/旧 Runtime 由 Host Archive 重新定位签发新引用，绝不跨源复用不透明令牌）并完成装配。 |

### 8.2 Renderer 新一代内容子系统（Layer 2 & Layer 3 — `apps/renderer/src/content/`）

| 动作 | 文件路径 | 职责说明 |
| --- | --- | --- |
| **新增** | `apps/renderer/src/content/index.ts` | 内容子系统唯一对外出口。 |
| **新增** | `apps/renderer/src/content/types.ts` | 领域模型：`ScannedBlock`、`BlockScanState`、`DocumentDefinitions`、`CodeFenceMeta`、`OmpUriInfo`、`InternalResourceRouter`、`ContentPolicy`。 |
| **新增** | `apps/renderer/src/content/policy.ts` | 10 类业务场景权限预设表（含 `tool-output` 与 `resource-viewer` 受限策略）。 |
| **新增** | `apps/renderer/src/content/sourceMap.ts` | 5 类坐标映射管理：原始源码 ↔ 流式修复 ↔ 块区间 ↔ 块内 AST/RichText 胶囊锚点 ↔ DOM Range 选区（处理转义、HTML 实体、CRLF、UTF-16 代理对/Emoji 与 KaTeX `copy-tex`）。 |
| **新增** | `apps/renderer/src/content/expandedBlocksCache.ts` | **Renderer 级全局共享 `ExpandedBlocksCache`**（16 MiB LRU，当前活跃会话优先保留、后台会话优先淘汰，向 `rendererResources.ts` 上报观测计数）。 |
| **新增** | `apps/renderer/src/content/vendor-{math-delimiters,markdown-stream}.d.ts` | `@omp-vendor/math-delimiters` 与 `@omp-vendor/markdown-stream` 的独立 TS 类型声明。 |
| **新增** | `apps/renderer/src/content/ContentContext.tsx` | 拆分静态策略上下文与按需订阅状态，避免无关 Context 变化穿透 `React.memo`。 |
| **新增** | `apps/renderer/src/content/streamHeal.ts` | 轻量流式行内预闭合（加粗/斜体/删除线/行内代码），跳过围栏/公式/代码/转义。 |
| **新增** | `apps/renderer/src/content/blockScanner.ts` | 增量块扫描器与文档级定义表维护（提取引用链接/脚注定义、索引受影响块、分配稳定 `blockKey`）。 |
| **新增** | `apps/renderer/src/content/blockParser.ts` | 单块 `unified` 编译器与缓存（缓存键含命中定义指纹 `matchedDefHash`，方案 A 对引用/脚注块附带命中定义解析后剥离定义节点）。 |
| **新增** | `apps/renderer/src/content/plugins/micromarkOmpTokens.ts` | **词法层扩展**：先于数学消费 `$$IMGn$$`/`$$VIDn$$`/`$$ATTn$$`/`$$MDLn$$`/`$$SECn$$`/`@s:` 与用户胶囊锚点（`$$SECn$$` 保持字面受保护）。 |
| **新增** | `apps/renderer/src/content/plugins/micromarkOmpMath.ts` | **词法层扩展**：正确处理单/双反斜杠与 `\(`/`\[`/`$`/`$$` 优先级，保护公式内 `*`/`_`/`^`（如 `$a*b*c$`）。 |
| **新增** | `apps/renderer/src/content/plugins/remarkGfmAlerts.ts` | GFM 5 态 Callout 提示块插件。 |
| **新增** | `apps/renderer/src/content/plugins/rehypeSafeHtml.ts` | 白名单安全 HTML 结构化净化插件（保护非白名单尖括号与泛型 `<T>` 还原为纯文本）。 |
| **新增** | `apps/renderer/src/content/plugins/rehypeOmpInline.tsx` | 单遍 HAST 行内展示增强：绑定 Atom/胶囊、识别全量 OMP 内部协议 URI 与策略允许时的魔法词。 |
| **新增** | `apps/renderer/src/content/hastRenderer.tsx` | HAST → React 渲染器：映射块/行内组件并按策略注入 `data-source-start`/`data-source-end`。 |
| **新增** | `apps/renderer/src/content/{ContentView,ContentInline,UserContentView}.tsx` | 块级内容主组件、行内轻量组件与统一用户消息混排组件（含选区复制协同与三态 `TruncatedBlockBar`）。 |
| **新增** | `apps/renderer/src/content/blocks/{CodeBlockView,MathBlockView,TableBlockView,CalloutBlockView,MediaBlockView,TruncatedBlockBar}.tsx` | 6 类专用内容块组件（含吸顶代码块/`diff` 块/96 KiB 护栏、KaTeX `trust:false` + `copy-tex`、自动图表、SVG 画布底色切换、字段级三态展开栏）。 |
| **新增** | `apps/renderer/src/content/inline/{OmpResourceChip,AtomChipView,InlineCodeView,ImageView}.tsx` | 4 类行内组件（按真实能力矩阵路由；`ImageView` 严格区分已签发资源 URL、原始本地路径→`LocalFileImage` 与外网防泄密 `ExternalImageCard`）。 |
| **新增** | `apps/renderer/src/content/workers/tableChartPool.ts` | 常驻表格自动图表轻量 Worker 池（30s 空闲回收 + 2s 熔断 + 4 MiB 共享 LRU 登记观测 + 前置门控 + 静默错误吞并）。 |
| **新增** | `apps/renderer/src/content/content.css` | 新一代内容排版与组件样式（严格遵守 `tokens.css` 语义色与动效 token，使用 `overflow-x: clip` 保障吸顶）。 |

### 8.3 高亮引擎、看图器、性能门禁与既有模块改造/清理清单

| 动作 | 文件路径 | 改动内容 |
| --- | --- | --- |
| **新增** | `apps/renderer/src/highlight/{languages,ompSemanticTheme,shikiEngine}.ts` | 语言别名与 `@shikijs/langs/*` 懒加载映射；OMP 语义 TextMate 主题（19 个闭合 `syn-*` 类）；纯 JS 引擎单例（`createJavaScriptRegexEngine({ forgiving: true })`）。 |
| **新增** | `apps/renderer/src/diagrams/diagramExport.ts` | 安全净化 SVG 下载 + 受像素上限保护（单边 `<= 4096 px` / 总像素 `<= 16M`）的 2× PNG 导出。 |
| **修改** | `apps/renderer/src/highlight/{compute,highlight.worker,protocol,HighlightedCode,toolCodeHighlight}.ts(x)` | 升级异步 Shiki Worker 与 `computeHighlightBatch`；`protocol.ts` 扩展闭合 `syn-*` 白名单并保留 `HIGHLIGHT_MAX_UNITS = 98,304` UTF-16 代码单元护栏；统一接入语言归一化。 |
| **修改** | `apps/renderer/src/{performanceOptions,rendererResources}.ts` | dev/prod 统一开启 `highlightWorker`；各共享缓存所有者向 `rendererResources` 上报诊断读数。 |
| **修改** | `apps/renderer/src/files/{fileTypes,pathResolution}.ts` | 新增高置信度 `isLikelyInlineFileReference`；为 `missing` 增设 15s 短时负缓存并取消无条件 500ms 二次自动重试。 |
| **修改** | `apps/renderer/src/graphics/{GraphicPreview,SvgFigureImage}.tsx` | 复用既有 `GraphicLeasePool`（解析线程与 WebGL 并发解耦）；支持静默失败回调与 SVG 画布底色模式。 |
| **修改** | `apps/renderer/src/diagrams/{MermaidFigure,DiagramViewer,diagramWindows,DiagramDockInstances}.ts(x)`、`apps/renderer/src/dock/types.ts`、`apps/renderer/src/conversation/LazyMermaid.tsx` | Mermaid 主题跟随重绘；泛化 `DiagramPanelDescriptor` 支持 `mermaid`/`svg`/`chart`；工具栏接入 `diagramExport.ts`。 |
| **修改** | `apps/renderer/vendor-primitives-plugin.ts`、`tsconfig.app.json`、`vite.config.ts`、`apps/renderer/package.json` | 注册 `@omp-vendor/{math-delimiters,markdown-stream}` 别名；**`vite.config.ts` 新增 `worker: { format: "es" }`、拆分独立 `"katex"` 与 `"shiki-core"` chunk**；安装 `shiki`（core/engine-javascript/langs）、`remark-cjk-friendly`、`remark-cjk-friendly-gfm-strikethrough`、显式声明 `katex`；Phase 5 移除旧 `rehype-highlight`/`lowlight`/`highlight.js`。 |
| **修改** | `apps/renderer/src/conversation/{markdown,UserMessageBody,ConversationItemView,ToolBody,conversationSource,conversationStore,conversationViewModel}.ts(x)` | `markdown.tsx` 瘦身为薄兼容门面并按场景注入 `ContentPolicy`；`conversationViewModel.ts` 完整透传字段级 `omissions` 并保持 `reply` 工具与 `replies[]` 正文优先级；`conversationStore.ts` 对接共享 `ExpandedBlocksCache` 与 `contentCursor` 原地合并；`UserMessageBody` 委托 `UserContentView`（不强绑定持久 `itemId`，保留外围状态/动作槽供响应线乐观待发气泡直接复用）。 |
| **修改** | `apps/renderer/src/workbench/WorkbenchCanvas.tsx` | 提供遵循第 7.3 节矩阵的 `InternalResourceRouter` 与大块独立分页只读文档查看入口。 |
| **修改** | `apps/renderer/src/perf-harness-entry.tsx`、**`scripts/streaming-perf-gate.mjs`** | **同步在压测入口与自动化门禁脚本中新增 `message.completed` 收尾帧测量、DOM 身份校验与非跟底滚动锚定漂移判定**。 |
| **修改** | `apps/renderer/src/deck/PlanEditor.test.tsx`（Phase 0 基线修复） | 修复预览分支 `QueuedDeck.tsx` 异步加载 `PlanCard` 导致的基线测试竞态（使用异步等待断言），保证升级前基线全绿。 |
| **修改** | `apps/renderer/src/styles/{tokens,workbench}.css`、`apps/renderer/src/i18n/locales/{zh,en}.ts`、`apps/renderer/src/preview/ContentGallerySamples.tsx`、`doc/feature-index.md` | 增补 `--syn-*`/Diff/Callout 语义色与成对中英文词条；扩充 t15 图鉴；同步更新 `doc/feature-index.md` 与 `doc/streaming-visual-spec.md`。 |
| **下线（Phase 5）** | `apps/renderer/src/conversation/{markdownBlocks.ts,markdownHistory.ts,magicKeywordMarkdown.tsx,NumericMarkdownTable.tsx,markdownSource.tsx}` | 仅在对应新路径通过全部等价与回归验收后安全移除。 |

---

## 9. 六阶段实施路线、可量化验收门禁与回退策略

### 9.1 可量化验收标准（Phase 0 采集真机基线后校准锁定）

| 指标 | 目标门禁（建议起点，Phase 0 真机校准） |
| --- | --- |
| **跨 Bridge 帧合规性** | 全部实时完成事件、历史分页（含 4×200 KiB、49×20 KiB、6×200 KiB、2,800 工具壳）与分片编码后 `<=` 预算上限，翻页无重复无遗漏。 |
| **全文分片回读一致性** | 每次成功非末尾读取严格满足 `nextOffset > offset`，全部分片拼接结果与公开脱敏投影逐字节一致；`redacted`/`unavailable` 零恢复入口；越界请求 100% 拒绝。 |
| **增量解析语义等价** | 全部回归语料（嵌套围栏、后置引用链接/脚注、中文标点加粗/删除线、`$$IMGn$$`/`$$SECn$$` 与公式混排、单/双反斜杠 `\(x\)`、`$a*b*c$`、白名单 HTML 与泛型 `<T>`）完成态与整篇标准解析语义一致。 |
| **未受影响已封口块重挂载** | `0 次` |
| **普通代码标识符路径探测** | `0 次` |
| **外部图片自动网络请求** | `0 次`（覆盖 Markdown、HTML `<img>` 与协议相对 URL） |
| **主题切换新增高亮计算任务** | `0 次` |
| **非跟底阅读锚点漂移** | `<= 2 CSS px`（异步富媒体/高亮/图片加载期间） |
| **流式收尾帧 p95** | `<= 32 ms`（经 `scripts/streaming-perf-gate.mjs` 新增 `message.completed` 场景自动门禁判定，同步记录单次严重长任务回归上限） |
| **多轮切换共享缓存占用** | Block AST / Highlight / TableChart / Graphic / 共享 `ExpandedBlocksCache` 单项及总占用均不超限，10 会话轮切后后台会话优先淘汰。 |

### 9.2 Phase 0 ~ Phase 5 实施计划、专项命令与回退边界

> **双 Worktree 并行执行提示**（详见 [`architecture-integration-plan.md`](architecture-integration-plan.md)）：
> - 与桌面响应架构并行开发时，本线可按 **Phase 0 → Phase 1 → Phase 3 → Phase 4**（纯前端无 Overlay 改动，期间 `TruncatedBlockBar` 兼容旧 `truncated` 兜底）先行推进，与响应线阶段 A / B 保持近零文件冲突；
> - **Phase 2（涉及 Overlay `bridge-capabilities.ts` 与 `studio.N`）** 待响应线阶段 B 完成管道隔离后合入 `main`（早于响应线阶段 C，避免双边同时 `omp:patches:regen` 冲突），最后执行 **Phase 5** 完成收口与旧代码清理。
>
> 本机存在 `.tools/build-cache/run.cjs` 时，下列检查命令均经其前缀执行（将缓存写入项目盘 `tmp/build-cache/`）。此外，`--only` 默认仅跑核心回归名单，涉及特定回归必须显式附加 `--suite`：
> ```powershell
> node .tools/build-cache/run.cjs npm run check -- --only studio-host --suite session-archive-reader
> node .tools/build-cache/run.cjs npm run check -- --only renderer --suite markdownHistory --suite UserMessageBody --suite fileLinks --suite i18n.test --suite PlanEditor
> ```

| 阶段 | 核心交付 | 专项验证门禁 | 回退边界 |
| --- | --- | --- | --- |
| **Phase 0 · 基线建设与修复** | ① 修复现有基线失败 [PlanEditor.test.tsx:55](../../../apps/renderer/src/deck/PlanEditor.test.tsx#L55)（`QueuedDeck.tsx` 异步加载 `PlanCard`）；② 固化复杂回归语料库；③ 扩展 `perf-harness-entry.tsx` 与 `scripts/streaming-perf-gate.mjs` 补齐 `message.completed` 收尾帧、DOM 身份、内存与非跟底锚定漂移基线采集。 | 上述 `--suite` 专项全绿、`npm run perf:streaming` 产出并锁定真机基线数值。 | 仅测试修复、语料与观测探针，零生产逻辑改动。 |
| **Phase 1 · 快赢止血（零协议变更）** | ① `isLikelyInlineFileReference` + `PathResolutionQueue` 15s 短时负缓存与取消 500ms 误重试；② `ImageView` / `ExternalImageCard`（区分已签发资源 URL、原始本地路径走 `LocalFileImage`、外网图零自动请求）；③ `tableChartPool.ts` 常驻池 + 严格前置门控 + 静默错误吞并。 | `renderer` 核心 + `--suite fileLinks` + 新增普通代码词零探测、外网图零请求、非数值表零报错单测。 | 独立模块提交，零影响分页与解析器。 |
| **Phase 2 · 全帧预算、字段级引用与全文回读闭环** | ① `transcript-budget.ts`（含 `presentation==="reply"` 与 `replies[]` 正文级保护、实时整帧预算、单消息 `contentCursor` 结构续读与历史 `olderCursor` 分离、UTF-8 标量兜底）+ `sync-studio-protocol.mjs` 白名单扩展；② 字段级 `ContentOmissions`（带 `ref?: never` 编译期约束）+ 三态 `DeferredProjectionStore`（`pending`/`persisted`/`unavailable` 与超 32 MiB 溢出处理）+ 消除消息/块重复大 `RichText`；③ 双模式 `session.transcript.readBlock`（`ref+version` 正常读 / `relocate` 旧端与断连重定位重签发 + `SessionTranscriptReadBlockResult` + `conversationViewModel.ts` + 共享 `ExpandedBlocksCache` + `TruncatedBlockBar` 展开/独立窗口）。 | `npm run protocol:sync:check`、`npm run test:tooling`、`npm run omp:patches:regen`（递增 `studio.N` 并确认 vendor 干净）、**`npm run omp:verify:patches`**（含 Overlay 回归测试）、`studio-protocol`/`studio-host --suite session-archive-reader`/`renderer` 全绿；覆盖 4×200 KiB、49×20 KiB、6×200 KiB 实时完成、512 KiB 换行/反斜杠分片、脱敏不可恢复、落盘前立即展开、断连跨源重签发、旧 Runtime 回退单测。 | 新增字段与 query 全向后兼容旧 Runtime 与旧页面。 |
| **Phase 3 · 词法优先增量内容引擎、源码映射与场景权限** | ① 搭建 `apps/renderer/src/content/` 与 `@omp-vendor/{math-delimiters,markdown-stream}` 桥接；② 10 类 `policy.ts` + 5 类映射 `sourceMap.ts` + `micromarkOmpTokens`（含 `$$SECn$$` 字面保护）+ `micromarkOmpMath`（单/双反斜杠与 `$a*b*c$`）+ `remark-cjk-friendly` 系列 + `rehypeSafeHtml` + 方案 A 增量引用链接与**文档级统一脚注管理**（全局编号、多次回跳、消息独立 DOM ID、脚注内嵌套链接）+ `streamHeal` + `ContentView`/`ContentInline`/`UserContentView`；③ `MathBlockView`（独立 `"katex"` chunk + `trust:false` + `copy-tex`）；④ `conversation/markdown.tsx` 切换薄门面并**同步完成全部调用点的 `ContentPolicy` 映射**（旧文件暂保留待 Phase 5 清理）。 | `renderer` 核心 + 全部 `--suite`；逐字回放等价、后置引用定向失效与防跨文档串链、跨段多脚注全局编号/回跳/嵌套链接、`$$IMG1$$`/`$$SEC1$$` 零误判、单双反斜杠与 `$a*b*c$`、中文标点加粗、DOM 身份保持、Plan Review 偏移、`UserContentView` 跨结构+转义/Emoji 选区复制回归、`i18n.test`。 | 门面单点切换，发现回归可即时切回旧实现定位。 |
| **Phase 4 · Shiki ES Worker、富媒体调度与统一看图导出** | ① `vite.config.ts` 配 `worker: { format: "es" }` 与 `"shiki-core"`/`"katex"` 独立拆包；② Shiki 纯 JS 后台高亮引擎（`languages.ts` + `ompSemanticTheme.ts` + `shikiEngine.ts` + `protocol.ts` 闭合 `syn-*` 白名单 + `98,304` UTF-16 代码单元护栏）统一覆盖 Markdown 与工具卡；③ `CodeBlockView`（吸顶顶栏/`diff` 底色/折行/折叠/CommandBlock）、`TableBlockView`、`MediaBlockView`（SVG 暗色画布底色切换 + 失败退源码）；④ 泛化 `DiagramViewer` 支持 `mermaid`/`svg`/`chart` + `diagramExport.ts`（安全 SVG & 像素受限 PNG 导出）；⑤ 全部共享缓存所有者接入 `rendererResources` 观测。 | `npm run check -- --production`（验证 Vite 6 ES Worker 拆包、沙箱 preload、CSP 零 WASM）；亮/暗切换零新高亮任务单测、超 98,304 代码单元降级单测、`GraphicLeasePool` 显存上限回归、PNG 超限缩放单测。 | `HighlightPool` 接口稳定，Worker 实现可独立回退。 |
| **Phase 5 · 视觉精修、协议路由全场景复核与旧代码清理** | ① 落地完整 `content.css` 与 `tokens.css` 语义色，清理 `workbench.css` 旧样式；② 落地 `OmpResourceChip` 真实能力矩阵与 `WorkbenchCanvas.tsx` 精准路由；③ 复核全部 15+ 渲染表面权限与交互；④ 扩充 `ContentGallerySamples.tsx`（t15 图鉴）；⑤ 安全下线旧 `markdownBlocks.ts`/`markdownHistory.ts`/`magicKeywordMarkdown.tsx`/`NumericMarkdownTable.tsx`/`markdownSource.tsx` 及旧 `lowlight`/`rehype-highlight`/`highlight.js`；更新 `doc/feature-index.md` 与 `doc/streaming-visual-spec.md`。 | ① `npm run check -- --all` 与 `npm run check -- --production` 全绿；② `npm run perf:streaming`（含 `message.completed` 收尾与锚定漂移门禁）全面达标；③ 预览模式（`marks=on/off`）+ 真实会话在亮/暗双主题执行 `zh → en → zh` 验收；④ `启动生产版.cmd` Electron 打包实测 Shiki 动态语言包与离线 KaTeX 加载。 | 所有旧路径仅在全套验收通过后于本阶段最后移除。 |

### 9.3 关键风险与兜底策略

| 风险点 | 应对措施 |
| --- | --- |
| **Shiki ES Worker 在 Electron `file://` 打包环境下的模块加载** | Phase 4 经 `npm run check -- --production` 并在 `启动生产版.cmd` 实测验证动态 `@shikijs/langs/*` ES Worker 加载；如遇打包路径兼容问题，可将高频 15 门核心语言预打包为 `shiki-worker-langs` 单异步 chunk 兜底。 |
| **极端载荷击穿 `1 MiB` Bridge 帧限** | 实时完成事件、历史分页与分片回读三者共享同一实测 `JSON.stringify` 编码终验口径；禁止过小 `maxEncodedBytes`；无换行超长正文退回 UTF-8 标量边界，确保严格收敛与每片推进。 |
| **完成事件到达瞬间立即展开触发落盘竞态** | Runtime `DeferredProjectionStore` 在事件发出前缓存公开脱敏投影，读回优先命中内存槽，彻底屏蔽 `agent-session.ts:6061→6121` 异步落盘窗口。 |
| **Context 变化穿透 `React.memo` 破坏性能** | `ContentContext` 拆分为极低频静态策略与按需订阅状态，未受文档级定义影响的已封口普通块不订阅高频变化字段。 |
| **多会话并存导致内存膨胀** | `ExpandedBlocksCache` 与 AST/Token/Chart 缓存全部采用 Renderer 级共享 LRU，活跃会话优先保留、后台会话优先淘汰，超过内联阈值的单块走分页只读查看器。 |
| **安全 HTML 误伤泛型 `<T>` 或引入 XSS** | 仅对明确白名单标签做结构化解析与属性净化，非白名单尖括号一律还原纯文本；KaTeX 强制 `trust: false` 与宏递归上限；外网图片零自动请求；PNG 导出限制最大像素防 OOM。 |
