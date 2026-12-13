# Worker 启动提示词：Chat 模式 — 无工具 Schema 的纯对话会话（Issue #94）

> 用途：直接将分割线以下的正文发送给编码 Agent / Worker 启动实现。权威设计与交互原型已落盘在 [chat-mode-plan.md](chat-mode-plan.md) 与 [chat-mode-visual-spec.html](chat-mode-visual-spec.html)。

---

请实现 OMP Studio 的 GitHub Issue #94（`[Feature Request] Chat 模式：无工具 schema 的纯对话会话`）。完整产品决策、分层架构、交互规范与验收标准已落盘在 `doc/chat-mode-plan.md`，交互视觉原型在 `doc/chat-mode-visual-spec.html`，请以这两份文档为权威规格执行。

## 一、开始前必读

1. `AGENTS.md`（分层与防御性校验尺度、架构约束、动效规则、国际化热切、预览模式隔离、OMP 补丁工作流与统一检查入口）
2. `doc/chat-mode-plan.md` 与 `doc/chat-mode-visual-spec.html`
3. `doc/feature-index.md` 的「工作台壳」「对话与 Composer」「会话、归档、Telemetry」「Host 内核」「Runtime overlay」相关章节
4. 直接相关的现有源码：
   - **OMP 上游 & 接缝**：`scripts/omp-seam.mjs`、`omp-patch/vendor/oh-my-pi/packages/coding-agent/src/{cli/flag-tables.ts,cli/args.ts,main.ts,sdk.ts,system-prompt.ts,session/session-entries.ts,session/session-manager.ts,session/agent-session.ts,utils/file-mentions.ts}`、`omp-patch/vendor/oh-my-pi/packages/ai/src/providers/{anthropic.ts,openai-responses.ts}`
   - **Runtime Overlay**：`omp-patch/overlay/packages/coding-agent/src/studio/{host/bootstrap.ts,host/session-recreate.ts,services/mode-control-service.ts,services/fork-service.ts,services/composer-mentions-service.ts,state-projector.ts}`
   - **契约 / Host / Desktop**：`packages/studio-protocol/src/contracts/`、`packages/client-contract/src/operations.ts`、`packages/studio-host/src/{workspace-registry.ts,session-catalog.ts,omp-workspace-adapter.ts}`、`apps/desktop/src/{host-factory.ts,session-commands.ts,runtime-session.ts,single-runtime-worker.ts}`
   - **Renderer**：`apps/renderer/src/sidebar/{AppSidebar.tsx,useProjectHistories.ts}`、`apps/renderer/src/conversation/{ConversationEmpty.tsx,ContextCard.tsx,RewindDialog.tsx}`、`apps/renderer/src/conversationWorkspace/{model.ts,store.ts,Workspace.tsx,Header.tsx}`、`apps/renderer/src/workbench/{AppShell.tsx,AppTopbar.tsx,WorkbenchCanvas.tsx,draftSession.ts,menus.tsx}`、`apps/renderer/src/composer/{draftStore.ts,draftSanitize.ts,commands.ts,mentions.ts,LargePasteMenu.tsx,sessionReference.ts}`、`apps/renderer/src/dock/{model.ts,toolGroups.ts,DockLauncher.tsx}`、`apps/renderer/src/panels/registry.ts`、`apps/renderer/src/{HomePage.tsx,HistoryPage.tsx,CommandPalette.tsx,commandPaletteCatalog.ts}`、`apps/renderer/src/preview/`、`apps/renderer/src/i18n/`

## 二、分阶段核心交付要求（逐项落齐）

### Phase 1：OMP 上游接缝与 Runtime Overlay（零工具 & 干净 System Prompt & 持久化）

先执行 `npm run omp:overlay:apply` 准备 vendor 工作区；新增触碰的上游文件必须先登记到 `scripts/omp-seam.mjs`，改动完成后统一用 `npm run omp:patches:regen` 回写补丁并按规范递增 `studio.N`（严禁手改 `.patch`）。

1. **Wire 层彻底省略 `tools`**：
   - 修复 `packages/ai/src/providers/openai-responses.ts`（含 `bedrock-mantle.ts` 复用路径）与 `anthropic.ts`（API Key 路径）：当 `context.tools` 为空数组（`length === 0`）时不序列化 `tools` 字段；Anthropic 第一方 OAuth 若端点确有协议要求仅保留 OAuth 兼容分支，不破坏现有 OAuth 认证。
2. **干净的 Chat 启动路径与极简/自定义/空 System Prompt**：
   - 在 `cli/flag-tables.ts`、`cli/args.ts`、`main.ts`、`sdk.ts` 增加 Studio 内部 Chat 启动参数（`--studio-chat` 等；自定义长提示词经私有临时文件或 `SessionHeader` 传递，**禁止把长自定义文本直接塞进 Windows CLI argv**）。
   - Chat 模式下：`toolNames: []`、`restrictToolNames: true`、`disableExtensionDiscovery: true`、`skills: []`、`rules: []`、`noContextFiles: true`，关闭 MCP / LSP / memory / autolearn / standby `goal`。
   - 经 `sdk.ts` 的 `options.systemPrompt` 短路彻底跳过 `system-prompt.md` 与 `project-prompt.md`（支持 `default` 2–3 句极简纯对话提示词、`custom` 自定义文本、`none` 空提示词），并抑制 `DateCwdReminderInjector` 向首轮消息注入托管 `cwd` 路径。
   - Chat 模式下 `generateFileMentionMessages` 关闭 `useHashLines`（避免给纯聊模型注入编码行号前缀），保持本机文本/PDF/DOCX/图片/视频 `@<绝对路径>` 自动读取无缝工作；`/btw` 在零工具主会话下调整 `side-channel-no-tools.md` 措辞避免提及工具目录。
3. **会话持久化与 Overlay 守卫**：
   - `SessionHeader` 新增向后兼容的可选字段 `studioSessionKind?: "chat"` 与 `studioChatSystemPrompt?: { mode: "default" | "custom" | "none"; text?: string }`。
   - `overlay/studio/host/bootstrap.ts`：Chat 会话跳过 `plan.defaultOnStartup` 自动进入 Plan 模式。
   - `overlay/studio/host/session-recreate.ts`：休眠复活时从 `SessionHeader` 还原 Chat 模式与原 `studioChatSystemPrompt`。
   - `overlay/studio/services/mode-control-service.ts`：Chat 会话拒绝 `plan`/`goal`/`vibe` 切换。
   - `overlay/studio/state-projector.ts`：在 `OperatorStateSnapshot` 投影 `sessionKind` 与 `chatSystemPrompt`。

### Phase 2：契约、Host 托管空间与 Desktop 生命周期

1. **契约扩展**（只加类型与纯结构，不写重复边界校验器或输出校验器）：
   - 扩展 `SessionKind = "agent" | "chat"` 与 `ChatSystemPromptConfig`；扩展 `session.create`（`sessionKind`、`chatSystemPrompt`）、`session.fork`（`targetWorkspaceId`、`targetSessionKind`）以及历史/目录/居民/快照读模型字段。
2. **托管 Chat 工作区与目录扫描**：
   - `workspace-registry.ts` 扩展 `managed?: "canvas" | "chat"`，提供懒初始化 `ensureChatWorkspace()`（落在 `<stateRoot>/chat/work`），对普通 `projects.list`、Skills 扫描与项目操作继续隔离。
   - `session-catalog.ts` 在 `ParsedHeader` 中解析 `studioSessionKind` 并透出 `sessionKind`。
   - **`host-factory.ts` 的 `catalog.locate` 改为 `entry => entry.managed !== "canvas"`**，将托管 Chat 工作区纳入全局会话 ID 定位范围（支撑 Agent 引用 Chat 与右键复制 ID 解析）。
3. **Worker 启动、恢复、权限隔离与「在项目中继续」**：
   - `session.create` 为 `chat` 时路由到托管 Chat 工作区，不要求先选代码项目、不改写 `activeWorkspaceId`，跳过 `applyApprovalMode`。
   - `session.resume` 先查 header/catalog 的 `sessionKind`，若是 `chat` 自动带上 `--studio-chat` 启动参数，绝不退化为 Agent。
   - `applyApprovalMode` 全局广播时跳过 `sessionKind === "chat"` 的居民进程。
   - 实现单向「在项目中继续」：通过 `session.fork` + `targetWorkspaceId` + `targetSessionKind: "agent"` 将 Chat 上下文分叉到目标代码项目新建 Agent 会话（剥离 `studioSessionKind` / `studioChatSystemPrompt`，迁移保留消息缩略图，原 Chat 保持不变）。
   - 一期仅本机 Host 支持；SSH 远端 Host 能力诚实标记不可用，Renderer 据此隐藏/禁用并给原因提示。

### Phase 3：Renderer UI、自适应降噪、跨会话引用、预览与 i18n

1. **侧栏置顶分组 & 文件树自动退让**：
   - `AppSidebar.tsx` 在 `#projectList` 最顶部固定渲染「纯对话」特殊分组节点（气泡图标、可展开、自带 `+` 按钮、无 dirty/移除项目菜单项），展示托管 Chat 历史与新建草稿行；零代码项目时立即可用。
   - 焦点切入 Chat 会话（含空白 Chat 草稿）时自动收起/隐藏底部 `Explorer` 文件树，切回任意 Agent 会话无损恢复原状态。
   - Chat 行右键 / `⋯` 菜单保留「复制会话 ID」「重命名」「归档」「删除」，新增「在项目中继续…」。
2. **新建对话空白页 `[ Agent | Chat ]` 居中切换栏**：
   - 在 `ConversationEmpty.tsx` 居中偏上实现无障碍 `tablist` 分段切换栏（支持键盘左右方向键），未发送前点击无缝切换 `Agent ↔ Chat`，保留已输入正文、图片、模型与思考强度（同步扩展 `draftStore` / `ConversationRef` / `reuseEmptyDraft` 并遵守 P0-5 击键预算）。
   - 无已打开项目时切 `Agent` 提示选择本地文件夹；发出首条消息后锁定 `sessionKind` 并隐藏切换栏。
3. **工作台自适应降噪（Chat 默认布局）**：
   - 对话区右侧工具卡列（`rail`）在 Chat 会话下默认设为**最小折叠形态（icon/compact）且仅保留 `ContextCard` 一张卡**（不挂载 `environment`、`git-quick`、`agents`、`jobs`）。
   - 右栏（`right`）与底栏（`bottom`）默认隐藏；面板注册表标注通用性，Chat 的「添加工具 / 新建标签」菜单隐藏编码/工作区专用面板，保留 `context`、`context-viewer`、`token-counter`、`btw`、`annotations`、`file-browser`、`browser`。
   - 顶栏 / 浮窗头将 `项目 › 分支` 替换为 `[Chat 徽标]`，隐藏 Handoff 与 Agent Hub；`RewindDialog` 在 Chat 下隐藏文件恢复选项。
4. **Composer 裁剪、系统提示词胶囊与 `@` / 附件**：
   - Chat 下隐藏 `ComposerApprovalPicker` 与 `ComposerModePicker`，原位放置轻量 `ChatSystemPromptControl` 胶囊（显示「默认 / 自定义 / 空」；首发前可编辑自定义或清空并随草稿持久化，首发后锁定只读并提供「复制」与「以此提示词新建纯对话」）。
   - 过滤工具/编码类 `/` 命令与 `@git:` / `@mcp:` / `@ssh:` / 本地子 Agent 收件人；`LargePasteMenu` 隐藏“写入会话文件（让工具读）”项；**完整保留添加文件、拖入本地文件/图片/视频、`@<绝对路径>`、`@m:`、`@s:`、`@chat:`**。
5. **Agent ↔ Chat 跨会话引用**：
   - 在 Agent 中粘贴右键复制的 Chat ID、拖入侧栏 Chat 行或使用 `@chat:`，均可定位并渲染会话胶囊；`sessionReference.ts` 的 `canUseNativeSessionReference` 对同本机 Host、未选手动摘录且无 ID 冲突的 Chat 目标放行原生 `session://<chat-id>`（Agent 可直接 `read session://<chat-id>`）。
   - 在 Chat 中引用 Agent 或其他 Chat 会话时，强制走内联 `<session-reference>` 摘录发送（因 Chat 无 `read` 工具）。
6. **首页、历史页、命令面板、预览模式与中英文 i18n**：
   - `HomePage` 新增「开始纯对话」快捷卡片；`HistoryPage` 支持「纯对话」分组、按 `全部 / 纯对话 / Agent` 筛选与徽标区分；`CommandPalette` 与 MDI `WindowTabAdd` 补齐「新建纯对话」入口。
   - 新增预览模式 fixture（覆盖置顶「纯对话」分组、演示 Chat 会话、零工具 `ContextCard` 与系统提示词演示，遵守 `marks=off`）；`zh.ts` 与 `en.ts` 对称补齐全部用户可见文案，确保同页 `zh → en → zh` 热切不丢草稿、不改图片身份。

## 三、硬约束与非目标

- 一期不做 SSH 远端 Host 支持、不做同会话原地 Agent ↔ Chat 切换、不做全局 System Prompt 预设库、不新增用户级 Rules/Skills 加载开关。
- 严格通过 `scripts/architecture.test.mjs`、`scripts/check-renderer-selects.mjs` 与 `scripts/check-renderer-motion.mjs`（普通单选用 `AppSelect`，动效用 `tokens.css` / `motion.css` / `motionReduced()`，不写重复校验器与输出校验器）。
- 保留工作区已有未提交改动；不执行 `git reset --hard`，不提交构建产物、日志或临时文件。
- 完成后同步更新 `doc/feature-index.md` 的功能落点，并更新 `doc/chat-mode-plan.md` 顶部状态。

## 四、测试与验证

1. **Runtime / Wire 层单测**：
   - 验证 `openai-responses`、`anthropic`（API Key）、`openai-completions`、`google` 等 Provider 在 `tools: []` 时请求体不包含 `tools` 字段；验证 Anthropic OAuth 兼容分支未回归。
   - 验证 Chat 会话 System Prompt 不含上游编码模板与 `cwd`，支持 `default / custom / none`，重启/休眠复活与 `session.resume` 后完整保持 Chat 属性。
   - 验证 Chat 会话跳过 `plan.defaultOnStartup`、拒绝 `plan/goal/vibe`、`applyApprovalMode` 不影响 Chat、以及 `@<绝对路径>` 文件自动读取关闭 hashline 且正常注入。
2. **Host & Renderer 行为测试**：
   - 覆盖零项目冷启动创建 Chat、新建页 `[ Agent | Chat ]` 切换保留草稿、侧栏置顶分组与左栏文件树自动收起/还原、右侧最小折叠 `ContextCard`、系统提示词首发锁定只读、Agent 引用 Chat（复制 ID / `catalog.locate` / `session://`）与 Chat 内联引用、单向「在项目中继续」Fork、历史筛选、预览隔离与 `zh → en → zh` 热切。
3. **统一检查入口**（本机若存在 `.tools/build-cache/run.cjs` 优先经它运行）：
   ```bash
   node .tools/build-cache/run.cjs npm run omp:verify:patches
   node .tools/build-cache/run.cjs npm run check -- --production
   ```
4. **交付回报要求**：
   - 修改/新增文件清单（按 上游接缝 / Overlay / Host & Desktop / Renderer 分组）与关键设计说明；
   - 实际执行的测试与检查命令及结果；
   - 未实机验证的外部边界项（例如真实云端模型抓包、macOS/Linux 实机、独立 Pin 浮窗手测等）。
