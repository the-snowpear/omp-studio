# Worker 启动提示词：Terminal 鼠标右键与快捷键（Issue #98）

> 用途：直接将分割线以下的正文发送给编码 Worker（或 subagent / Orca worker）启动实现。详细设计与验收清单已落盘在 [terminal-context-menu-plan.md](terminal-context-menu-plan.md)。

---

请实现 OMP Studio 的 GitHub Issue #98（`[Feature Request] 支持在 Terminal 页面使用鼠标右键`）。完整产品决策、架构拆分、状态决策表、i18n 键表与测试清单已落盘在 `doc/terminal-context-menu-plan.md`，请以该文档为权威规格执行。

## 一、开始前必读

1. `AGENTS.md`（协作约定、架构约束、动效规则、国际化规范、预览模式隔离与验证入口）
2. `doc/terminal-context-menu-plan.md`（本次任务的完整实现计划与全部已确认决策）
3. `doc/feature-index.md` 的「终端、窗口铬、设置、诊断」与「平台层」章节
4. 直接相关的现有源码：
   - `apps/desktop/src/security.ts`、`apps/desktop/test/security.test.ts`
   - `apps/renderer/src/TerminalPane.tsx`、`apps/renderer/src/TerminalPane.test.tsx`
   - `apps/renderer/src/tmux/TmuxWindowView.tsx`、`apps/renderer/src/tmux/TmuxWindowView.test.tsx`
   - `apps/renderer/src/browser/browserLinks.tsx`、`apps/renderer/src/menus.tsx`、`apps/renderer/src/ToastHost.tsx`
   - `apps/renderer/src/keyboard/shortcuts.ts`、`apps/renderer/src/platform.ts`、`apps/renderer/src/dock/SurfaceContext.tsx`
   - `apps/renderer/src/settings/appSettings.ts`、`apps/renderer/src/preview/settingsPreview.ts`、`apps/renderer/src/SettingsPage.tsx`、`apps/renderer/src/settings/catalog.ts`

## 二、核心交付要求（逐项落齐）

1. **Electron 权限放行（不新增剪贴板 IPC）**：
   - 在 `apps/desktop/src/security.ts` 的 `RENDERER_PERMISSION_MATRIX` 放行 `"clipboard-read": true`，并按文件规范更新注释中的调用点说明。
   - 同步更新 `apps/desktop/test/security.test.ts`（含受信任文档放行、矩阵键列表、`setPermissionCheckHandler` 一致性以及非信任来源仍拒绝 `clipboard-read`）。
2. **共享终端右键交互与统一上下文菜单**：
   - 抽取共享模块（如 `apps/renderer/src/terminalInteractions.ts` 与 `apps/renderer/src/TerminalContextMenu.tsx`），同时接入普通终端 `XtermScreen`（`TerminalPane.tsx`）和 tmux 分屏 `TmuxPaneScreen`（`tmux/TmuxWindowView.tsx`）。
   - **合并现有链接菜单**：悬停 `http(s)://` 链接右键时，在统一菜单顶部展示「在内置浏览器打开 / 在系统浏览器打开 / 复制链接」+ 分隔线 + 终端操作组（复制 / 粘贴 / 全选 / 分隔线 / 清屏）；右键瞬间快照 `hoveredLink` 与 `hasSelection`，避免鼠标移入菜单时状态跳变。
   - **两种右键模式**（读取 `settings.terminalRightClickBehavior`，默认 `"menu"`）：
     - `"menu"`：打开统一上下文菜单。
     - `"copyPaste"`：有选区先复制并清选区 → 否则若悬停链接则弹统一菜单 → 否则直接粘贴（不可写/已结束时不写入并给出提示）。
   - **TUI 鼠标上报让位**：当 `term.modes.mouseTrackingMode !== "none"` 且 `!event.shiftKey` 时，仅 `event.preventDefault()` 阻止原生菜单，不弹 Studio 菜单也不触发复制/粘贴；按住 `Shift + 右键` 强制触发 Studio 右键行为。
   - **复制 / 粘贴细节**：
     - 剪贴板统一走 `surfaceWindow(doc).navigator.clipboard`（兜底 `navigator.clipboard`），失败经 `pushGlobalToast({ message, icon }, doc)` 给出中英文提示。
     - 复制成功后调 `term.clearSelection()` 并 `term.focus()`；失败保留选区。
     - 粘贴直接调 `term.paste(text)`（不弹多行确认框），随后 `term.focus()`；终端已结束或只读（`!writable`）时禁用「粘贴」并附 `title` 禁用原因。
   - **菜单交互与无障碍**：
     - 复用 `MenuItem`、`useRowMenuAnchor` 与 `createPortal(..., surface.body)`，容器使用 `menu title-menu-popover` + `role="menu"`（兼容主题、动效门禁、`DockLauncher` 全屏 `Escape` 守护及独立 Pin 浮窗）。
     - `onMouseDown` 阻止默认与冒泡，不破坏 xterm 选区；支持外部点击、`Escape`、`Tab`、`blur` 与单实例关闭；支持 `ArrowUp`/`ArrowDown`/`Home`/`End` 键盘导航；关闭/执行后归还 `term.focus()`。
3. **终端复制/粘贴快捷键（`attachCustomKeyEventHandler`）**：
   - Windows/Linux 绑定 `Ctrl+Shift+C`（有选区复制并清选区）与 `Ctrl+Shift+V`（可写时粘贴），返回 `false` 不透传 PTY；**保留普通 `Ctrl+C` 恒发 SIGINT**。
   - macOS 兼容 `⌘C` / `⌘V`（桌面端复用原生 Edit 菜单，**禁止导致双粘贴或阻断原生菜单**；Web UI 兜底）；**禁止拦截 `⌘K` / `Ctrl+K` / `Ctrl+Shift+K`**。
   - 菜单仅在复制/粘贴项用 `formatShortcut` 标注对应平台 `kbd`，全选和清屏不标 `kbd`。
   - xterm 实例在重挂/adoption 期间通过 ref 读取最新状态，避免旧闭包。
4. **设置项、搜索、预览隔离与 i18n**：
   - 在 `appSettings.ts` 与 `preview/settingsPreview.ts` 新增 `terminalRightClickBehavior`（默认 `"menu"`）。
   - 新增 `apps/renderer/src/settings/TerminalSettings.tsx`（用 `SettingSection` / `SettingRow` / `AppSelect` + 重置按钮），挂载到 `SettingsPage.tsx` 的 `"files"`（「工具与终端」）页签顶部（**必须同时覆盖 `legacyGroupContent("files")` 和 `groupContent("files")` 两个分支**），通过 `ctl` 读写确保预览模式不污染真实 `localStorage`。
   - 在 `apps/renderer/src/settings/catalog.ts` 的 `files` 组登记搜索条目。
   - 在 `apps/renderer/src/i18n/locales/zh.ts` 与 `en.ts` 对称补全全部新增用户可见文案（组件经 `useI18n()` 读取，复用既有 `terminal.clear`）。

## 三、硬约束与非目标

- 不改 Host 契约、`client-contract`、`studio-protocol` 或 `omp-patch/`。
- 不动左侧终端会话列表 `.term-item`、不动 `RecordingPlayer.tsx`、不动既有 `terminalTmuxCloseAction` 位置、不新增多行粘贴确认框、不新增原生 `<select>`。
- 组件 CSS 不写字面时长、裸缓动曲线、`transition: all` 或自定义 `prefers-reduced-motion`（需通过 `check:motion`）。
- 保留工作区已有未提交改动，不执行 `git reset --hard`、不提交构建产物/日志/临时截图。
- 如文档索引有新增核心模块落点，可同步补充 `doc/feature-index.md` 的终端条目，并把 `doc/terminal-context-menu-plan.md` 顶部状态按实际进度更新。

## 四、测试与验证

1. 补齐并跑通覆盖 `doc/terminal-context-menu-plan.md` §5.1 全部场景的行为测试（注意同步补齐 `TerminalPane.test.tsx` 与 `TmuxWindowView.test.tsx` 中的 xterm mock）。
2. 若本机存在 `.tools/build-cache/run.cjs`，优先经它运行检查与测试：
   ```bash
   node .tools/build-cache/run.cjs npm run check -- --only desktop --suite security
   node .tools/build-cache/run.cjs npm run check -- --only renderer --suite TerminalPane --suite TmuxWindowView --suite i18n --suite SettingsPage
   node .tools/build-cache/run.cjs npm run check
   ```
   （若另有新增测试文件，一并跑通。）
3. 交付回报时请简明列出：
   - 修改/新增的文件清单与核心设计要点；
   - 实际执行的验证命令及通过结果；
   - 未实机验证的外部环境边界项（如 macOS 实机原生菜单、打包 `file://` 实测、独立 Pin 浮窗、真实 TUI 手测等）。
