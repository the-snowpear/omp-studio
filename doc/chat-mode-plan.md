# Chat 模式（无工具 Schema 纯对话会话）产品与架构方案

> 状态：已实现（2026-12-11），配套 Runtime 为 `19.4.3-studio.9`。侧栏的「纯对话」和「项目与对话」为同级分区。
>
> 关联议题：[#94 `[Feature Request] Chat 模式：无工具 schema 的纯对话会话`](https://github.com/the-snowpear/omp-studio/issues/94)
>
> 范围：OMP 上游接缝 + Runtime Overlay + Host / Desktop + Renderer（一期仅支持本机 Host，SSH 远端留给后续版本）

---

## 1. 背景与目标

OMP Studio 当前所有工作台会话均为编码 Agent 会话，每次模型请求都会注入完整工具 Schema、编码 System Prompt 与工作区上下文。对于问答、写作、翻译、头脑风暴等纯对话场景，存在三类痛点：

1. **Token 浪费**：大量工具 Schema 与工程规范提示词占用上下文窗口。
2. **行为偏移**：模型可能误触发工具调用，或受限于编程提示词（如验证代码改动、工作目录约束）。
3. **入口摩擦**：打开 Studio 必须先选择本地代码文件夹，纯聊天记录被迫混入某个业务仓库的会话树。

### 核心目标

- 在不割裂现有工作台（流式渲染、MDI 多窗/分屏、草稿持久化、分支/分叉、导出、历史、模型与采样控制）的前提下，提供**开箱即用、零工具 Schema、无代码目录依赖**的一等 **Chat 会话**。
- 严格满足 Wire 层验收：Chat 会话请求体**不包含 `tools` 字段/工具定义**（API Key 协议族完全省略；OAuth 协议族遵循其端点兼容约束），不出现工具调用卡片。
- 与现有 Agent 会话体系有机衔接：支持在 Agent 对话中像引用其他 Agent 一样引用 Chat 会话（拖拽、粘贴 ID、`@chat:`、`session://` 读取），并支持单向将 Chat 会话 Fork 到指定代码项目继续干活。

---

## 2. 上游 OMP 现状与必须解决的 4 个技术缺口

基于对 pinned 上游（`omp-patch/vendor/oh-my-pi`）与 Studio 运行时的源码核查，直接给 `omp` 传 `--no-tools --no-skills --no-rules --no-context-files --no-extensions` **不足以**达成目标，存在 4 个必须补齐的缺口：

| 缺口 | 源码位置 | 现状问题 | 方案处理 |
| --- | --- | --- | --- |
| **1. 编程 System Prompt 泄露** | `packages/coding-agent/src/system-prompt.ts`（L1155–1259）、`sdk.ts`（L5186–5216） | 即使传了 `--no-tools` 等全部关闭参数，仍会渲染 `system-prompt.md` + `project-prompt.md`（且因 `"read"` 不在 `tools` 内还会触发 `internalUrlReference` 全量兜底）；即使传 CLI `--system-prompt`，`project-prompt.md`（含 `<workstation>` 与编码 `<critical>`）仍无条件追加；`DateCwdReminderInjector` 仍向首轮用户消息注入 `cwd`。 | 新增 Studio 专用 Chat 模式启动参数，在 `sdk.ts` 直接走 `options.systemPrompt` 短路（完全绕过两份编码模板），并抑制 `DateCwdReminderInjector` 的 `cwd` 注入（仅保留纯日期或省略）。 |
| **2. Wire 层仍发出 `"tools": []`** | `packages/agent/src/agent-loop.ts`（L1105–1139）、`packages/ai/src/providers/openai-responses.ts`（L1819）、`anthropic.ts`（L4064–4077） | `Agent.#state.tools` 默认是 `[]`，`normalizeTools([])` 返回 `[]`（truthy）。`openai-responses.ts`（含 `bedrock-mantle.ts`）判断 `if (context.tools)` 仍会序列化 `"tools": []`；`anthropic.ts`（含走 Anthropic 协议的 Kimi）在 `toolPlan.tools` 为 `[]` 时也发出 `"tools": []`。 | `openai-responses.ts` 与 `anthropic.ts` 改为仅在工具数组非空（`length > 0`）时序列化 `tools` 字段；Anthropic 第一方 OAuth 若端点协议强制要求 `tools: []` 则保留仅限 OAuth 的兼容分支，API Key 与其他所有 Provider 一律彻底省略 `tools` 字段。 |
| **3. 会话形态未持久化，`resume` 会退化为 Agent** | `packages/coding-agent/src/session/session-entries.ts`（L77–121）、`apps/desktop/src/runtime-session.ts`（L945–953） | `SessionHeader` 不保存 `--no-tools` / 会话类型 / 自定义 System Prompt。重开历史会话或重启应用后，`session.resume` 会以完整 Agent 模式拉起 Worker。 | 在 `SessionHeader` 扩展向后兼容的可选字段 `studioSessionKind?: "chat"` 与 `studioChatSystemPrompt?: StudioChatSystemPromptConfig`，由 `session-catalog.ts` 前缀扫描识别并在 `session.resume` 时自动带回 Chat 启动参数。 |
| **4. 启动副作用与全局状态串扰** | `overlay/studio/host/bootstrap.ts`（L300–309）、`apps/desktop/src/runtime-session.ts`（L817–875） | `plan.defaultOnStartup` 会在新会话启动时自动执行 `enterPlan()`；`applyApprovalMode` 会把权限变更广播到所有 resident Worker。 | Chat 会话启动时跳过 `plan.defaultOnStartup`；`StudioModeControlService` 拒绝 `plan`/`goal`/`vibe`；`applyApprovalMode` 跳过 `chat` 居民进程。 |

> **关键发现（为什么无需工具也能支持 `@` 与加入文件）**：上游 `AgentSession.prompt()`（`agent-session.ts` L10995–11013）调用的 `extractFileMentions` + `generateFileMentionMessages`（`utils/file-mentions.ts`）**完全独立于工具系统**。用户在 Composer 中点击添加文件、拖入本地文件或输入 `@<绝对路径>`，Runtime 会在发送前自动读取本地文本（最高 5 MiB）、经 `markit` 转换的 PDF/DOCX、图片（最高 25 MiB 自动缩放）与视频预览，直接作为 `FileMentionMessage` 注入消息上下文——不消耗工具 Schema、不触发工具调用。

---

## 3. 终态产品决策（已确认）

1. **产品形态与空间归属（方案 C）**
   - 不在 `NavRail` 新增独立全屏页面，也不把 Chat 塞进某个代码项目下。
   - 引入会话一等属性 `sessionKind: "agent" | "chat"`，**会话级不可变**（不允许同一条会话中途原地切换 Agent ↔ Chat，避免破坏 Prompt Cache 与含 tool 历史被 Provider 拒收）。
   - 所有 Chat 会话统一归属**全局「纯对话」分组**，由 Host 侧隐藏托管工作区（`managed: "chat"`，复用无限画布 `managed: "canvas"` 隔离机制）承载，**无需选择任何代码仓库即可开聊**，也不在代码项目树中制造“能读该项目代码”的错觉。
2. **侧栏与新建对话页交互**
   - **侧栏（`AppSidebar`）**：将**「纯对话」作为一级分区**放在「项目与对话」上方；两个标题同级，纯对话直接列出会话（对话气泡图标，可展开/折叠，悬停自带 `+` 新建纯对话按钮，无 `dirty` 计数、无「移除项目」菜单项），支持运行态胶囊、草稿标识、分页与右键操作，与项目节点视觉统一。
   - **新建对话空白页（`ConversationEmpty`）**：在空白页**居中偏上**位置放置类似经典 ChatGPT 风格的 **`[ Agent | Chat ]` 分段切换标签栏**。未发出首条消息前可一键切换，保留已输入草稿、图片、模型与思考强度；发出首条消息后锁定类型，切换栏随空态收起。
3. **工作台自适应降噪**
   - 切到 Chat 会话时，工作台自动进入纯净形态：
     - **对话区右侧工具卡列（`rail`）**：默认设为**最小折叠形态（compact/icon）**，且**仅保留 `ContextCard` 一张卡**（不挂载 `environment`、`git-quick`、`agents`、`jobs`）。
     - **右栏（`right`）与底栏（`bottom`）**：默认隐藏；Chat 会话的「添加工具 / 新建标签」菜单屏蔽编码/工作区专用面板，仅保留通用对话辅助面板。
     - **左侧栏底部 `Explorer`（文件树）**：焦点落到 Chat 会话时自动收起/隐藏，让整条侧栏服务会话列表；切回任意项目 Agent 会话时自动还原原展开状态。
4. **System Prompt 策略**
   - **默认内容**：极简通用纯对话提示词（2–3 句，诚实定位为纯对话助手、不假装具备文件/终端/工具能力），彻底屏蔽上游编码提示词与 `cwd` 提醒。
   - **会话级自定义**：在 Chat 的 Composer 工具条上放置轻量「系统提示词」胶囊（显示「默认 / 自定义 / 空」）。**首条消息发出前**可自由编辑自定义文本或一键清空（进入零系统提示词裸模型模式），随草稿本地持久化；**发出首条消息后锁定为只读查看**（保护 Prompt Cache，弹窗内提供「复制」与「以此提示词新建纯对话」）。一期不做全局预设库。
5. **Skills / Rules / Context Files 与 `@` / 文件加入**
   - **默认全关，不暴露额外开关**：不加载工具、扩展、MCP、LSP、Memory、项目/全局 Context Files（`AGENTS.md`/`CLAUDE.md`）、Rules、Skills；保留纯文本 Prompt Templates 展开。
   - **保留对话框 `@` 与加入文件体验**：添加文件按钮、拖拽本机文件/图片/视频、长文本粘贴、图片批注、`@<路径>` 自动读取文件、`@m:`（模型切换）、`@s:`（命名秘密）、`@chat:`（会话引用）均保持可用。
6. **跨会话引用与单向流转**
   - **Agent 引用 Chat（完整对齐现有 Agent 间引用系统）**：
     - 右键 Chat 会话行 / 菜单支持「复制会话 ID」，粘贴到 Agent 对话 Composer 中可自动定位并解析为会话胶囊；支持将侧栏 Chat 行或 Chat 浮窗拖入 Agent 输入框；Agent 的 `@chat:` 候选列表支持检索 Chat 会话。
     - Agent 引用本机 Chat 会话时支持原生 `session://<chat-id>`（上游 `SessionProtocolHandler` 已全局扫描 sessions 目录，Agent 可直接调用 `read session://<chat-id>`，也可手动挑选摘录）。
     - Chat 引用 Agent 或另一条 Chat 会话时，因 Chat 无 `read` 工具，自动走内联 `<session-reference>` 摘录发送。
   - **单向流转「在项目中继续」**：Chat 会话菜单提供「在项目中继续（转为 Agent）」，让用户选择目标代码项目，将当前 Chat 对话上下文 Fork 到该项目下创建全新的 Agent 会话。
7. **一期范围边界**
   - **一期包含**：核心 Chat 全链路、侧栏置顶分组、新建空白页 `Agent | Chat` 居中切换栏、工作台降噪（右侧最小折叠 Context 卡 + 隐左栏文件树）、Composer 裁剪与 System Prompt 胶囊、首页「开始纯对话」入口、历史页「纯对话」分组/按类型筛选/徽标、单向「在项目中继续」、Agent 引用 Chat（复制 ID / 拖拽 / `@chat:` / `session://`）、预览模式 fixture 与中英文热切。
   - **一期不做**：SSH 远端 Host 支持（本机先行，SSH 目标下隐藏「纯对话」分组、新建页仅 Agent 或灰置 Chat 并给出「远端 Host 暂不支持」提示）；同会话原地 Agent ↔ Chat 切换；全局 System Prompt 预设库；用户级 Rules/Skills 开关。

---

## 4. 界面层级、呈现与交互规范

### 4.1 入口矩阵

| 表面 | 入口位置 | 交互行为 |
| --- | --- | --- |
| **侧栏置顶分组** | 「项目与对话」上方的同级「纯对话」分区，标题右侧 `+` | 点 `+` 新建空白草稿并默认选中 `Chat`；点行打开历史/草稿 Chat 会话；无代码项目时同样可用 |
| **侧栏顶部操作区** | `.sb-actions` 主按钮「新建对话」 | 新建空白草稿：当前在 Chat 或无代码项目时默认选中 `Chat`，当前在代码项目时默认选中 `Agent`；右侧可进入空白页一键翻转 |
| **新建对话空白页** | `ConversationEmpty` 居中偏上 `[ Agent \| Chat ]` 分段栏 | 点击即时切换草稿类型，保留已输入正文、图片、模型与思考强度；无已打开项目时切 `Agent` 提示选择本地文件夹 |
| **首页（`HomePage`）** | 快捷操作区新增「开始纯对话」按钮/卡片 | 直接跳回工作台并打开默认选中 `Chat` 的空白草稿，未打开项目也能立即可聊 |
| **命令面板 / 窗口 `+` / 快捷键** | `CommandPalette` 新增 `新建纯对话`；MDI `WindowTabAdd` 提供「新建对话（项目）」与「新建纯对话」 | 与侧栏保持一致的草稿创建与复用语义（`reuseEmptyDraft` 区分 `sessionKind`） |
| **历史页（`HistoryPage`）** | 工作区选择含「纯对话」分组，类型筛选提供「当前工作区全部会话」、Agent 和「纯对话」 | 每条记录带清晰图标/徽标；保留归档、解档、重命名、置顶、导出、全文检索、永久删除 |

### 4.2 新建空白页 `[ Agent | Chat ]` 切换状态机

```
               ┌──────────────────────────────────────┐
               │       未绑定草稿（Draft / Empty）     │
               │   居中偏上显示 [ Agent | Chat ] 切换栏 │
               └───────────────────┬──────────────────┘
                                   │
           ┌───────────────────────┴───────────────────────┐
           ▼                                               ▼
   选中 Agent（绑定项目 workspaceId）                选中 Chat（绑定 managed chat）
   • 显示项目名 / 选择项目入口                        • 显示极简纯对话欢迎语
   • Composer：审批 + 模式 + 模型 + 思考              • Composer：系统提示词胶囊 + 模型 + 思考
   • Rail：项目默认布局；左栏文件树可见                • Rail：最小折叠 ContextCard；左栏文件树隐藏
           │                                               │
           │ ◀── 点击分段栏互切（保留正文/图片/模型/思考）──▶ │
           │     （剥离不兼容项：如切 Chat 时清除 mode 胶囊， │
           │       切 Agent 时保留草稿正文并挂回当前项目）    │
           │                                               │
           ▼ 发送首条消息（session.create）                  ▼ 发送首条消息（session.create）
   锁定 sessionKind = "agent"                       锁定 sessionKind = "chat"
   隐藏分段切换栏                                     隐藏分段切换栏，系统提示词锁定只读
```

- **草稿复用（`reuseEmptyDraft`）与持久化（`draftStore`）**：
  - `ComposerDraftRecord` 与 `ConversationRef` 新增 `sessionKind?: "agent" | "chat"` 及 `chatSystemPrompt?: StudioChatSystemPromptConfig`。
  - 空白草稿复用时同时比对 `sessionKind`，避免点击「新建纯对话」误复用到一个空的 Agent 草稿（或允许在当前空白页原地翻到 `Chat`）。
  - 用户仅修改了 `chatSystemPrompt` 但正文/胶囊为空时，行为对齐 `DraftSessionPreset`（阻止误复用但不生成侧栏草稿行）；一旦输入非空正文/胶囊，立刻在「纯对话」置顶分组下生成新建草稿行并跨重启持久化。

### 4.3 工作台外壳与 Dock 自适应降噪

| 区域 | Agent 会话 | Chat 会话 |
| --- | --- | --- |
| **顶栏 / 浮窗标题栏** | `项目名 › Git 分支 › 对话标题` + Fork / Handoff / Agent Hub | `[Chat 徽标] › 对话标题` + Fork / 在项目中继续 / 导出 / 对话选项（隐藏分支、Handoff、Agent Hub） |
| **左栏底区（`Explorer` 文件树）** | 按用户偏好展示/折叠 | 焦点切到 Chat 时自动隐藏，整条侧栏给对话列表；切回任意 Agent 会话时无损恢复原状态 |
| **对话内工具栏（`rail`）** | 默认展开：`environment`、`context`、`git-quick`、`agents`、`jobs` | 默认**最小折叠态（compact/icon）**，且仅保留 **`context`（ContextCard）** 一张卡 |
| **右栏（`right`）与底栏（`bottom`）** | 按工作区/默认布局 | 默认全隐藏；新建标签/添加工具菜单仅显示通用面板：`context`、`context-viewer`、`token-counter`、`btw`、`annotations`、`file-browser`、`browser`（隐藏 `files`、`environment`、`git-quick`、`git`、`changes`、`commit`、`terminal`、`problems`、`tests`、`agents`、`jobs`、`agent-detail`、`computer`、`disassembler`、`local-files`） |
| **MDI 多窗与独立窗口 Pin** | 支持拖出、并排吸附、Pin | 完全支持（允许 Chat 浮窗与 Agent 窗口左右分屏、拖拽聊天行到 Agent 输入框） |

> **MDI 混合场景细节**：当工作台同时打开一个 Agent 窗口和一个 Chat 窗口时，各窗口的 `DockStore` 原本就按 `conversationDockScope` 独立隔离；左侧栏共享的 `Explorer` 跟随当前**获得焦点的窗口**（焦点在 Chat 窗口时自动收起，点击 Agent 窗口时立刻恢复）。

### 4.4 Composer 裁剪与 `@` / 附件行为细则

1. **工具条布局**：
   - 隐藏：`ComposerApprovalPicker`（审批权限）、`ComposerModePicker`（`plan` / `goal` / `vibe` / `Loop` / `Prewalk` / `orchestrate` / `workflowz`）。
   - 新增：**系统提示词胶囊（`ChatSystemPromptControl`）**，置于原审批/模式位，展示当前状态：
     - `系统提示词 · 默认`（未修改）
     - `系统提示词 · 自定义`（已填自定义文本，hover 预览前两行）
     - `系统提示词 · 空`（显式清空，零系统提示词）
     - 点击弹层：草稿期提供三态快捷切换（默认 / 自定义 / 清空）与多行编辑框；已发送后显示锁定标签 + 只读正文 +「复制」+「以此提示词新建纯对话」。
   - 保留：附件按钮、`@` 按钮、`/` 按钮、`ComposerModelPicker`（模型 + 高级采样 + 思考强度滑条）、服务档位（Speed/Fast）、输入历史、语音听写、发送/停止/队列/继续播放键。
2. **`/` 命令菜单**：
   - 保留：`/new`、`/clear`、`/compact`、`/btw`、`/drop`、`/export`（以及纯文本 Prompt Templates `/template:...`）。
   - 过滤：`/plan`、`/goal`、`/vibe`、`/commit`、`/local`、`/agents`、`/skills` 等工具/编码命令。
3. **`@` 提及与文件加入**：
   - **添加文件按钮 / 拖入本地文件 / 系统文件浏览器拖入**：
     - 图片：走现有多模态图片胶囊（支持 `ImageAnnotatorModal` 图片批注与剪贴板原图）。
     - 文本 / 代码 / PDF / DOCX / 视频：生成文件胶囊（`@<绝对路径>`），由上游 `generateFileMentionMessages` 在发送时自动读取内容注入上下文；**长文本粘贴菜单（`LargePasteMenu`）在 Chat 下隐藏“写入会话文件（让工具读）”选项**，只保留内联文本芯片/包裹块/展开编辑。
     - Chat 模式下 `generateFileMentionMessages` 关闭 `useHashLines`（避免给纯聊模型塞入编程用的 `12:ab|` 行号前缀），并将截断提示中的 `read` 工具引导改为普通截断说明。
   - **`@` 下拉作用域**：
     - 保留：`@m:`（模型切换）、`@s:`（命名秘密）、`@chat:`（引用历史会话）、直接输入本机绝对路径文件补全。
     - 隐藏/跳过：`@git:`、`@mcp:`、`@ssh:`、本地子 Agent 收件人（`agent://`）以及空托管目录的相对文件扫描。
4. **Rewind / Fork / BTW**：
   - **Rewind**：纯对话无文件改动，`RewindDialog` 隐藏“代码文件恢复统计与选项”，仅展示对话回退确认。
   - **Fork**：同类型分叉保留 `sessionKind: "chat"` 与原 `chatSystemPrompt`；另有独立菜单项 **「在项目中继续…」**，选定已注册代码项目后调用分叉接口生成该项目的 `agent` 会话并切入。
   - **BTW**：在 Chat 会话内正常可用；上游 `side-channel-no-tools.md` 在主会话零工具时省略“Tool catalog attached only to keep prompt cache warm”措辞，改为简洁侧边问答提示。

---

## 5. 分层技术架构与契约设计

严格遵守 `AGENTS.md` 分层原则（输入校验只留在执行层一处，不写输出/事件校验器，不把 mock 写进 Host/protocol）。

### 5.1 协议与契约层（`studio-protocol` & `client-contract`）

1. **核心类型**（`packages/studio-protocol/src/contracts/sessions.ts` 或对应会话契约文件）：
   ```ts
   export type SessionKind = "agent" | "chat";

   export type ChatSystemPromptMode = "default" | "custom" | "none";

   export interface ChatSystemPromptConfig {
     readonly mode: ChatSystemPromptMode;
     /** 仅在 mode === "custom" 时有值，已 trim，上限 32 KiB */
     readonly text?: string;
   }
   ```
2. **契约扩展**（`packages/client-contract/src/operations.ts`）：
   - `session.create` 输入新增：
     - `readonly sessionKind?: SessionKind;`（缺省 `"agent"`）
     - `readonly chatSystemPrompt?: ChatSystemPromptConfig;`
   - `session.fork` 输入新增：
     - `readonly targetWorkspaceId?: WorkspaceId;`
     - `readonly targetSessionKind?: SessionKind;`（用于「在项目中继续」：从 Chat 分叉到目标项目并转为 `"agent"`）
   - `WorkspaceRecord` / `HistoryEntry` / `SessionCatalogEntry` / `ResidentRuntimeSummary` / `OperatorStateSnapshot` 新增可选只读字段：
     - `readonly sessionKind?: SessionKind;`（旧数据缺省视作 `"agent"`）
     - `OperatorStateSnapshot` 另增 `readonly chatSystemPrompt?: ChatSystemPromptConfig;`（供锁定后的只读胶囊展示）。
   - 新增（或复用 `projects.list` 附带）托管 Chat 工作区标识 query / 字段（如 `chatWorkspaceId?: WorkspaceId`），不把托管目录路径暴露给 Renderer，也不将其混入普通 `projects` 列表。

### 5.2 上游 OMP 接缝层（`omp-patch/patches/` & `scripts/omp-seam.mjs`）

按 `scripts/omp-seam.mjs` 既有分组归口，改动后统一执行 `npm run omp:patches:regen` 并递增 `studio.N`：

| 补丁组 | 涉及文件 | 改动要点 |
| --- | --- | --- |
| `0001-studio-cli-entry.patch` | `cli/flag-tables.ts`、`cli/args.ts`、`main.ts` | 新增 Studio 内部启动参数 `--studio-chat`（布尔）与 `--studio-chat-system-prompt-mode <default\|custom\|none>` / `--studio-chat-system-prompt-file <path>`（或经 env/bridge 传递，避免长提示词超 Windows 命令行长度限制！**推荐通过临时受控文件或 env/header 读取，不在 argv 塞长文本**）。`buildSessionOptions` 在 `--studio-chat` 时构造零工具选项：`toolNames: []`、`restrictToolNames: true`、`disableExtensionDiscovery: true`、`skills: []`、`rules: []`、`noContextFiles: true`、`chatMode: true`。 |
| `0002-studio-session-runtime.patch` | `session/session-entries.ts`、`session/session-manager.ts`、`session/agent-session.ts`、`utils/file-mentions.ts`（如需新增进分组） | ① `SessionHeader` 新增可选字段 `studioSessionKind?: "chat"` 与 `studioChatSystemPrompt?: { mode: "default" \| "custom" \| "none"; text?: string }`，并在 `SessionManager.create` / `fork` 时写入；② `agent-session.ts` 在 `chatMode` 下调用 `generateFileMentionMessages` 时传 `useHashLines: false`；`runEphemeralTurn`（`/btw`）在零工具主会话下使用无工具版侧边提示语；③ `packages/ai/src/providers/anthropic.ts` 与 `openai-responses.ts`（登记进 `omp-seam.mjs`）修复 `tools: []` 序列化问题：空数组时不写入请求体 `tools` 字段（Anthropic 仅在 `isOAuthToken` 且端点确需时保留 `tools: []` 兼容）。 |
| `0004-studio-extensibility.patch` | `sdk.ts`、`system-prompt.ts` | ① `CreateAgentSessionOptions` 新增 `chatMode?: boolean`；② `chatMode === true` 时：通过 `options.systemPrompt` 短路完全跳过 `system-prompt.md` 与 `project-prompt.md`（`default` 模式使用内置极简 2–3 句通用纯对话提示词，`none` 模式传 `[]`，`custom` 模式传 `[text]`）；③ 抑制 `DateCwdReminderInjector` 中的 `cwd` 路径注入（避免向模型暴露托管目录路径）；④ 关闭 memory / autolearn / auto-qa / standby `goal` 工具。 |

> **长自定义 System Prompt 传参安全设计**：Windows 命令行有长度上限且进程参数可能被本机工具看到，因此**不要把自定义 System Prompt 明文放进 CLI `--system-prompt` 参数**。建议做法：Host 在拉起新建 Chat Worker 时，若 `mode === "custom"`，通过私有临时只读文件（0600，Worker 读取后即删，仿 `--bridge-token-file` 机制）或由 `SessionManager` 首次写入 JSONL `SessionHeader` 后交由 Worker `--resume` / 读取；resume 时 Worker 直接从 JSONL `SessionHeader.studioChatSystemPrompt` 恢复，零重复传递！

### 5.3 Runtime Overlay 层（`omp-patch/overlay/packages/coding-agent/src/studio/`）

1. **`host/bootstrap.ts`**：当 `session.isChatMode` 为真时，跳过 `plan.defaultOnStartup` 自动进入 Plan 模式。
2. **`host/session-recreate.ts`**：休眠复活（`recreateSession`）时从打开的 `SessionManager.getHeader()` 读取 `studioSessionKind` 与 `studioChatSystemPrompt`，确保 5 分钟闲置回收后再唤醒仍然保持纯净 Chat 状态与同一系统提示词。
3. **`services/mode-control-service.ts`**：在 Chat 会话下对 `plan` / `goal` / `vibe` 切换命令返回明确业务拒绝错误。
4. **`services/state-projector.ts`**：在 `OperatorStateSnapshot` 中投影 `sessionKind` 与 `chatSystemPrompt`。
5. **`services/fork-service.ts`**：支持 `targetWorkspaceId` / `targetSessionKind`（或由 Desktop `session-commands.ts` 协同落盘新会话到目标项目 cwd 并将 header 标记为 `agent`，同时保留历史消息与缩略图迁移，剥离 `studioSessionKind: "chat"` 与 `studioChatSystemPrompt`）。
6. **`services/composer-mentions-service.ts`**：Chat 会话下跳过 `vcs` / `mcp` / `ssh` / 空 cwd 相对文件源；Agent 会话的 `@chat:` 源可继续工作，结合 Renderer/Host 补充全局 Chat 会话候选。

### 5.4 Host & Desktop 层（`packages/studio-host/` & `apps/desktop/`）

1. **托管 Chat 工作区（`workspace-registry.ts` & `host-factory.ts`）**：
   - `StoredWorkspace.managed` 扩展为 `"canvas" | "chat"`。
   - 新增懒初始化 `ensureChatWorkspace()`：目录落在 `<stateRoot>/chat/work`（空目录，只作为 OMP `SessionManager` 的稳定 `cwd` 锚点，永不扫描项目文件/Git/Skills）。
   - `omp-workspace-adapter.ts` 保持 `!entry.managed` 过滤——普通项目列表、Skills 扫描、`workspace.open/remove/move` 继续隔离托管工作区。
   - **关键点（支持跨会话引用！）**：`host-factory.ts` 中的 `catalog.locate` 从 `filter(entry => !entry.managed)` 改为 **`filter(entry => entry.managed !== "canvas")`**，把 `managed === "chat"` 纳入全局 ID 查找范围！
2. **会话目录扫描（`packages/studio-host/src/session-catalog.ts`）**：
   - `ParsedHeader` 新增 `sessionKind?: "agent" | "chat"`，解析 JSONL 首行 `studioSessionKind === "chat"`。
   - `SessionCatalogEntry` 透出 `sessionKind`，前端无需打开会话即可在侧栏、历史页、搜索结果中精确渲染图标与筛选。
3. **Worker 启动与恢复（`apps/desktop/src/session-commands.ts`、`runtime-session.ts`、`single-runtime-worker.ts`）**：
   - **`session.create`**：若 `sessionKind === "chat"`，自动定位到 `ensureChatWorkspace()`（不要求前端先选中代码项目，也不改变 `registry.activeWorkspaceId`），拉起 Worker 时附带 `--studio-chat` 及系统提示词配置；跳过 `applyApprovalMode`。
   - **`session.resume`**：先读取目标会话的 header/catalog 元数据；若 `sessionKind === "chat"`，自动带上 `--studio-chat`（System Prompt 直接从 JSONL header 还原），绝不退化为 Agent。
   - **`applyApprovalMode`**：全局权限同步遍历 `residents` 时显式跳过 `resident.sessionKind === "chat"`。
   - **「在项目中继续」（Chat → Agent Fork）**：在 `session-commands.ts` 校验目标 `targetWorkspaceId` 为合法非托管项目，将源 Chat 会话的保留分支写入目标项目目录对应的新 JSONL（header 写入目标 `cwd`，不写 `studioSessionKind: "chat"`），并按常规新会话打开。
   - **SSH 远端边界**：远端 Host 能力表中一期将 `chatMode` 标记为 `false`（或不暴露 `chatWorkspaceId`），Renderer 诚实隐藏/提示「SSH 远端暂不支持纯对话」。

### 5.5 跨会话引用链路（Agent ↔ Chat）

| 场景 | 触发方式 | 解析与发送机制 |
| --- | --- | --- |
| **Agent 引用 Chat** | 右键 Chat「复制会话 ID」粘贴进 Agent / 拖拽 Chat 行或窗口到 Agent Composer / Agent 中 `@chat:` 选择 | `catalog.locate` 包含 `managed: "chat"`，立刻命中并展示 Chat 标题与摘录弹窗。若用户未手动勾摘录且同在本机 Host，放宽 `sessionReference.ts` 的 `canUseNativeSessionReference`：当目标会话来自托管 Chat 工作区且无本工作区 ID 冲突时，允许发送原生 `session://<chat-id>`，Agent 直接调用上游 `read session://<chat-id>` 读取全文/按轮次读取；若用户选了摘录，则发送内联 `<session-reference>`。 |
| **Chat 引用 Agent 或另一条 Chat** | 同上（复制 ID / 拖拽 / `@chat:`） | 因当前会话为 `chat`（无 `read` 工具），`canUseNativeSessionReference` 强制返回 `false`，Composer 自动回退为内联 `<session-reference>`（自动带入最近摘要或提示用户点开摘录弹窗挑选消息），保证模型无需工具就能真正读到引用内容。 |

### 5.6 Renderer 层（`apps/renderer/`）

| 模块 | 文件 | 核心改动 |
| --- | --- | --- |
| **会话与草稿模型** | `conversationWorkspace/model.ts`、`store.ts`、`composer/draftStore.ts`、`draftSanitize.ts`、`workbench/draftSession.ts` | `ConversationRef`、`ComposerDraftRecord`、`DraftSessionPreset` 支持 `sessionKind` 与 `chatSystemPrompt`；`reuseEmptyDraft` 与持久化水合完整往返；不破坏 P0-5 击键预算。 |
| **侧栏置顶分组** | `sidebar/AppSidebar.tsx`、`sidebar/useProjectHistories.ts` | 在侧栏目录内，将「纯对话」和「项目与对话」渲染为两个同级一级分区（气泡图标、可展开、自带 `+`、加载托管 Chat 工作区历史与新建草稿）；焦点切入 Chat 时自动收起底部 `Explorer` 文件树，切回项目时还原；Chat 行右键菜单保留「复制会话 ID」「重命名」「归档」「删除」，新增「在项目中继续…」。 |
| **新建空白页切换栏** | `conversation/ConversationEmpty.tsx`、`workbench/WorkbenchCanvas.tsx` | 居中偏上新增 `[ Agent \| Chat ]` 分段切换组件（遵守 `motion.css` 动效规范与无障碍 `tablist`）；点击互切原地更新未绑定草稿的 `sessionKind` 与目标工作区（无项目切 Agent 时展示「选择本地文件夹」引导）；保留正文/图片/模型/思考强度。 |
| **Dock 降噪与布局** | `dock/model.ts`、`dock/toolGroups.ts`、`dock/DockLauncher.tsx`、`panels/registry.ts` | 为 `sessionKind === "chat"` 提供独立默认布局（`rail` 设为最小折叠态且只含 `["context"]`，`right`/`bottom` 隐藏）；工具面板注册表增加 `chatCompatible?: boolean` 标记，Chat 会话的「添加工具」菜单自动过滤编码面板。 |
| **Composer 裁剪与系统提示词** | `workbench/WorkbenchCanvas.tsx`、`composer/ChatSystemPromptControl.tsx`（新）、`composer/commands.ts`、`composer/mentions.ts`、`composer/LargePasteMenu.tsx`、`composer/sessionReference.ts` | Chat 下隐藏审批与模式选择器，显示 `ChatSystemPromptControl` 胶囊；过滤工具类 `/` 命令与仓库类 `@` 作用域；隐藏长粘贴“写入会话文件”项；完善 Agent ↔ Chat 跨引用解析规则。 |
| **顶栏 / 首页 / 历史 / Rewind** | `workbench/AppTopbar.tsx`、`conversationWorkspace/Header.tsx`、`HomePage.tsx`、`HistoryPage.tsx`、`conversation/RewindDialog.tsx`、`CommandPalette.tsx`、`commandPaletteCatalog.ts` | 顶栏/浮窗头替换项目面包屑为 Chat 徽标；首页增加「开始纯对话」；历史页支持「纯对话」分组、按类型筛选与徽标；Rewind 在 Chat 下隐藏文件恢复区。 |
| **预览模式与国际化** | `preview/fixtures.ts`、`preview/chatModePreview.ts`（新）、`i18n/zh.ts`、`i18n/en.ts` | 预览模式同步提供「纯对话」置顶分组、演示 Chat 会话、零工具 `ContextCard` 演示数据与系统提示词只读演示；遵守 `marks=off` 与中英文热切（`zh → en → zh` 不丢草稿、不改图片身份）。 |

---

## 6. 关键边界条件与防坑清单

1. **零项目冷启动**：用户首次打开 Studio 或移除了所有代码项目时，侧栏「纯对话」分组与首页「开始纯对话」立即可用；默认空白页自动落在 `Chat` 标签，不再被 `"Choose a project first"` 拦住。
2. **模型兼容性**：若用户为 Chat 会话选择了标记 `requiresNativeTools(model)` 的特殊模型，发送前/运行时给出清晰中英文错误提示（建议切换常规对话模型），不静默失败。
3. **默认 System Prompt 文案定调**：保持极简克制（约 40–60 tokens），不强加冗余人设，例如：
   > You are a helpful conversational assistant in a tool-free chat session. You do not have access to local files, a shell, or external tools unless the user explicitly attaches content to the message. Answer directly and concisely.
4. **隐私与托管目录隔离**：托管目录 `<stateRoot>/chat/work` 绝不写入用户项目文件，不纳入 `projects.list`、`managedSkillSources`、Git 监控；删除 Chat 会话时照常走 `session.delete` 清理 JSONL、artifacts、遥测、缩略图与草稿。
5. **与既有 `noContextFiles` 的关系**：保留 Command Palette 中的 `new-without-context`（它仍是带完整工具的 Agent 会话，仅跳过项目指令文件），文案上与「新建纯对话（无工具）」清晰区分。
6. **架构与样式门禁**：新增单选控件统一用 `AppSelect`；`[ Agent | Chat ]` 切换动效与弹窗过渡遵守 `styles/motion.css` 与 `tokens.css`（不写裸时长/曲线、`motionReduced()` 兼容）；不新增重复边界校验器或输出校验器。

---

## 7. 实施阶段拆分与验收标准

### 阶段拆分建议

1. **Phase 1 — Runtime & Wire 底座（可独立单测验收）**
   - 上游接缝：`packages/ai` 空 tools 省略、`sdk.ts` Chat 极简/自定义/空 System Prompt 与去 `cwd` 注入、`SessionHeader` 持久化、`file-mentions` 关 hashline、`/btw` 零工具提示调整。
   - Overlay：`bootstrap.ts` 跳过 `plan.defaultOnStartup`、`mode-control-service` 拦截、`state-projector` 投影、`session-recreate` 休眠恢复。
   - 执行 `npm run omp:patches:regen` 与 Runtime 源码验证测试。
2. **Phase 2 — Host & Desktop 托管空间与生命周期**
   - `workspace-registry` 扩展 `managed: "chat"`、`session-catalog` 解析 `sessionKind`、`host-factory` 的 `catalog.locate` 纳入托管 Chat。
   - `session-commands` / `runtime-session` / `single-runtime-worker` 支持 `session.create(chat)`、`session.resume` 自动还原、`applyApprovalMode` 跳过 Chat、以及 `session.fork` 跨项目转 Agent。
3. **Phase 3 — Renderer UI、交互降噪、跨引用与预览/i18n**
   - 侧栏置顶「纯对话」分组 + 自动收起/还原左栏文件树。
   - 新建空白页 `[ Agent | Chat ]` 居中分段切换栏 + 草稿保留与持久化。
   - Chat 默认 Dock（右侧最小折叠 `ContextCard` + 隐藏编码面板）+ Composer 降噪 + `ChatSystemPromptControl` 胶囊。
   - Agent ↔ Chat 跨会话引用（复制 ID / 拖拽 / `@chat:` / `session://`）、首页入口、历史页筛选/徽标、Rewind 适配、「在项目中继续」菜单。
   - 预览 fixture 与中英文热切验收。

### 验收标准

- **Wire 层验收（硬标准）**：抓包/测试验证 OpenAI Completions、OpenAI Responses、Anthropic（API Key）、Gemini、Bedrock 在 Chat 会话下的 HTTP 请求体**不包含 `tools` 字段**；System Prompt 仅含默认极简文案 / 用户自定义文案 / 空，不含上游编码规范或 `cwd` 路径。
- **行为与持久化验收**：
  - 模型直接以纯文本回答，不出现工具调用卡片；`ContextCard` 显示工具占用为 `0`。
  - 重启应用、Worker 闲置休眠复活或从历史页重开 Chat 会话后，仍保持 Chat 类型与原 System Prompt（锁定只读）。
  - 在 Chat 中拖入本地文本/PDF/图片或 `@<路径>`，模型可准确读取内容并回答。
  - 在 Agent 中粘贴右键复制的 Chat 会话 ID 或拖入 Chat 行，可正确解析胶囊并通过 `session://<chat-id>` 读取内容；Chat 中引用 Agent 会话自动走内联摘录。
  - 从 Chat 执行「在项目中继续」Fork 到指定项目后，新会话具备完整历史上下文与正常 Agent 工具能力，原 Chat 不受影响。
  - 切回任意 Agent 会话时，所有既有工具、审批、模式、文件树与布局行为完全不变。
- **质量门禁**：
  - `npm run check -- --production` 通过（含架构约束、选择器、动效、类型、核心测试、生产包）。
  - 预览模式（含 `?marks=off`）与真实模式下均通过同页 `zh → en → zh` 语言热切，草稿、图片与系统提示词状态不丢失。
