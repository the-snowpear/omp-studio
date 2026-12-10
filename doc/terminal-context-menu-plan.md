# Terminal 鼠标右键交互与终端快捷键接入计划（Issue #98）

立项：2026-12-10。来源：[Issue #98 — 支持在 Terminal 页面使用鼠标右键](https://github.com/the-snowpear/omp-studio/issues/98)。

状态：**已实现并完成焦点与布局体验优化，专项回归与默认检查门禁通过；§5.3 实机复核尚未执行**。配套 Worker 启动提示词：[terminal-context-menu-worker-prompt.md](terminal-context-menu-worker-prompt.md)。

---

## 0. 摘要与已确认的产品决定

目标：在 Terminal 面板的终端屏幕上提供完整的鼠标右键交互体验（默认弹出上下文菜单，可选切换为「有选区即复制、无选区即粘贴」），合并现有 URL 链接右键菜单，正确配合 TUI 鼠标上报，并补齐无冲突的终端复制/粘贴快捷键与对应本机设置。

| 决策项 | 最终结论 |
|---|---|
| 右键交互模式 | 默认弹出统一终端上下文菜单（`menu`）；并在本地设置页提供切换为「有选区即复制、无选区即粘贴」（`copyPaste`）的选项 |
| 菜单基础操作项 | **复制、粘贴、全选、清屏**（复制与粘贴之间无分隔；全选与清屏之间加分隔线） |
| 覆盖范围 | 普通终端屏幕（`TerminalPane.tsx` `XtermScreen`）+ tmux 控制模式分屏窗格（`tmux/TmuxWindowView.tsx` `TmuxPaneScreen`），共享同一套菜单、交互与设置；tmux 窗格沿用同款四项，不混入额外分屏命令 |
| URL 链接右键合并 | 合并进统一终端右键菜单：右键命中悬停 URL 时，顶部显示链接组（在内置浏览器打开 / 在系统浏览器打开 / 复制链接）+ 分隔线 + 终端基础项；`copyPaste` 模式下优先级为「有选区先复制 → 无选区但命中链接则弹统一菜单 → 否则直接粘贴」 |
| TUI 鼠标上报协作 | 当 `term.modes.mouseTrackingMode !== "none"` 时，普通右键交由 TUI 程序处理（仅 `preventDefault()` 阻止浏览器原生菜单，不弹 Studio 菜单也不触发复制/粘贴）；按住 **`Shift + 右键`** 绕过鼠标上报，强制触发 Studio 右键行为 |
| 剪贴板读取方案 | 在 `apps/desktop/src/security.ts` 的 `RENDERER_PERMISSION_MATRIX` 中放行 `"clipboard-read"`（同步更新注释与 `security.test.ts`）；Renderer 统一经 `surfaceWindow(doc).navigator.clipboard` 读写，不新增 Electron 剪贴板 IPC；读取/写入失败经 `pushGlobalToast(..., doc)` 提示 |
| 多行粘贴与复制后选区 | 粘贴直接调用 `term.paste(text)`，**不弹多行确认框**（依赖 xterm 内置 `\r?\n -> \r` 与 bracketed paste 处理）；复制成功后**清空终端选区**（`term.clearSelection()`）并恢复焦点，失败时保留选区并 toast 提示（菜单复制与智能复制一致） |
| 菜单关闭后的焦点 | `Escape`、终端操作、复制链接和内置浏览器打开失败恢复终端焦点；外部点击、`Tab`、窗口 `blur`、其他菜单打开及成功打开内置/系统浏览器时保留目标焦点 |
| 键盘快捷键与 `kbd` 徽标 | 仅绑定复制与粘贴：Windows/Linux 使用 `Ctrl+Shift+C` / `Ctrl+Shift+V`，macOS 兼容 `⌘C` / `⌘V`（桌面端复用原生 Edit 菜单避免双粘贴，Web UI 兜底）；**保留 `Ctrl+C` 恒发 SIGINT**；**不抢占 `⌘K` / `Ctrl+K`**（全局命令面板）；菜单仅在复制/粘贴项标注对应平台 `kbd`，全选与清屏不标 `kbd` |
| 设置项落点 | 放在设置页「工具与终端」（`files`）分组顶部，新增本机「集成终端」设置小节（与 `<FileViewerSettings />` 同级，覆盖新/旧两套设置页，接入设置搜索与预览隔离）；不移动现有 `terminalTmuxCloseAction` |

---

## 1. 现状分析与约束边界

### 1.1 代码现状

1. **普通终端（`apps/renderer/src/TerminalPane.tsx`）**：
   - `XtermScreen` 使用 `@xterm/xterm` v6 + `@xterm/addon-fit`。
   - 目前仅在 `onContextMenu` 中判断 `hoveredLink.current`，命中时弹出 `BrowserLinkMenu`（`apps/renderer/src/browser/browserLinks.tsx`）；非链接处右键无 Studio 行为。
   - 可写性判断：`writable = session.targetId !== null || !api.persistent || controlling`；终态由 `session.status === "ended"` 决定。
   - `XtermScreen` 通过 `useSurfaceDocument()` 适配主窗口与独立 Pin 系统窗口（`?dockHost=...`），xterm 实例在容器迁移时通过 `termParentMissing` 执行 DOM adoption + `host.term.open(node)`。
2. **tmux 分屏（`apps/renderer/src/tmux/TmuxWindowView.tsx`）**：
   - `TmuxPaneScreen` 同样挂载 `@xterm/xterm` v6 与 `registerTerminalBrowserLinks`，并在 `onContextMenu` 里仅处理 `hovered.current` 的 `BrowserLinkMenu`。
   - 不可写条件由 `ended`（`topology.state !== "attached" || pane.dead`）传入；面板父容器的 `onMouseDown` 会在点击非激活窗格时先发 `selectPane`。
   - 预览模式下渲染 `.tmux-demo-pane` 占位而非 `TmuxPaneScreen`。
3. **Electron 安全基线（`apps/desktop/src/security.ts` & `apps/desktop/test/security.test.ts`）**：
   - `RENDERER_PERMISSION_MATRIX` 当前为 `{ media: true, "local-fonts": true, "clipboard-sanitized-write": true }`，显式拒绝 `"clipboard-read"`，并注释说明「新增权限需随功能同次提交并写明调用点」。
   - Electron 43 的 `setPermissionCheckHandler` 与 `setPermissionRequestHandler` 均使用 `"clipboard-read"` 权限名（见 `node_modules/electron/electron.d.ts`）。
   - `apps/desktop/test/security.test.ts` 属于核心门禁套件（`scripts/core-suites.mjs`），强断言了 `RENDERER_PERMISSION_MATRIX` 的精确键列表。
4. **全局快捷键与 macOS 菜单栏**：
   - `apps/desktop/src/platform/app-menu.ts`：`Edit` 菜单使用原生 role（`copy` / `paste` / `selectAll`），`View` 菜单将 `Command+K` 绑定为 `view.commandPalette`。
   - `apps/renderer/src/workbench/AppShell.tsx`：非 macOS 桌面下监听 `Ctrl+K`（命令面板）、`Ctrl+Shift+K`（Skills）、`Ctrl+B`、`Ctrl+J`、`Ctrl+Shift+O`。
   - `apps/renderer/src/keyboard/shortcuts.ts`：`formatShortcut({ key: "C", shift: true, mac: { key: "C", shift: false } })` 在 Windows/Linux 输出 `"Ctrl ⇧ C"`，在 macOS 输出 `"⌘C"`。
5. **菜单原语、层级与动效门禁**：
   - `apps/renderer/src/menus.tsx` 提供 `MenuItem`（带 `icon` / `kbd` / `disabled` / `title`→`data-tip`）和 `useRowMenuAnchor`（视口边界钳制 + 窗口 resize/scroll 重定位）。
   - `apps/renderer/src/dock/DockLauncher.tsx` 通过选择器 `.menu[role="menu"]` 保护 Dock 全屏模式：按下 `Escape` 时优先关闭菜单，不退出全屏。
   - xterm 的 `.xterm-helpers` 在 `node_modules/@xterm/xterm/css/xterm.css` 中创建 `z-index: 5` 的独立层叠上下文；`.title-menu-popover` 使用 `--z-menu: 60`（位于 `WindowFrame` 与 `.dock-fullscreen` 之上）。
   - `scripts/check-renderer-motion.mjs` 禁止组件 CSS 出现字面时长、裸缓动曲线、`transition: all` 或自定义 `prefers-reduced-motion`；复用 `.menu.title-menu-popover` 自动继承 `--motion-pop`。
   - `scripts/check-renderer-selects.mjs` 禁止产品源码新增原生 `<select>`，设置项下拉必须使用 `AppSelect`。

### 1.2 非目标（严守边界）

- 不改造左侧终端列表（`.term-item`）右键菜单。
- 不改造 `RecordingPlayer.tsx`（只读录制回放）。
- 不新增 Electron 剪贴板 IPC（不改 `preload.ts` / `chrome-api.ts`）。
- 不新增多行粘贴二次确认弹窗。
- 不移动现有 `FontSettings.tsx` 中的 `terminalTmuxCloseAction`。
- 不修改 Host 契约、`client-contract`、`studio-protocol` 或 `omp-patch/`。

---

## 2. 详细架构与模块设计

### 2.1 模块拆分

新增共享模块（按功能命名，不按版本命名）：

1. **`apps/renderer/src/terminalInteractions.ts`**（纯交互逻辑与动作封装，可独立单测）
   - 终端快捷键规格常量（复用 `ShortcutSpec` / `formatShortcut`）：
     - `TERMINAL_COPY_SHORTCUT`: `{ key: "C", shift: true, mac: { key: "C", shift: false } }`
     - `TERMINAL_PASTE_SHORTCUT`: `{ key: "V", shift: true, mac: { key: "V", shift: false } }`
   - 剪贴板读写与错误提示封装：
     - `copyTerminalSelection(term, doc, messages)`: 若 `!term.hasSelection()` 返回 `false`；调用 `surfaceWindow(doc).navigator.clipboard?.writeText(text)`，成功后调用 `term.clearSelection()` 并 `term.focus()`；失败时保留选区并调用 `pushGlobalToast({ message: messages.copyFailed, icon: "alert" }, doc)`。
     - `pasteIntoTerminal(term, doc, options: { writable, ended, messages })`: 若 `ended || !writable` 直接返回（在智能右键模式下按需 toast 不可粘贴提示）；调用 `surfaceWindow(doc).navigator.clipboard?.readText()`，若返回值非空（`text.length > 0`）调用 `term.paste(text)`，最后 `term.focus()`；异常时调用 `pushGlobalToast({ message: messages.pasteFailed, icon: "alert" }, doc)`。
     - `copyTextWithToast(text, doc, failedMessage)`: 用于菜单中「复制链接」。
   - 右键分发决策函数 `resolveTerminalRightClick(...)`：
     - 输入：`{ mouseTrackingMode, shiftKey, behavior, hasSelection, hoveredLink, writable, ended }`
     - 决策表：

| `mouseTrackingMode !== "none"` | `shiftKey` | `behavior` | `hasSelection` | `hoveredLink` | 最终动作 |
|---|---|---|---|---|---|
| 是 | 否 | 任意 | 任意 | 任意 | `passthrough-tui`（仅 `preventDefault()`，交由 TUI） |
| 否（或 `shiftKey=true`） | — | `"menu"` | 任意 | 任意 | `open-menu`（带 `hoveredLink` 若存在） |
| 否（或 `shiftKey=true`） | — | `"copyPaste"` | 是 | 任意 | `copy`（复制选区，成功后清选区） |
| 否（或 `shiftKey=true`） | — | `"copyPaste"` | 否 | 非空 | `open-menu`（保留链接菜单 + 终端项） |
| 否（或 `shiftKey=true`） | — | `"copyPaste"` | 否 | 空 | `paste`（可写则粘贴；只读/已结束时提示不可粘贴） |

   - 键盘拦截绑定 `attachTerminalShortcuts(term, getContext)`：
     - `getContext()` 通过 ref 提供最新 `{ writable, ended, doc, platform, nativeMenuOwnsShortcuts, messages }`，避免 xterm 实例跨挂载/重渲染后的闭包陈旧。
     - `event.type !== "keydown" || event.isComposing` → 返回 `true`（放行）。
     - **Windows / Linux（`platform !== "darwin"`）**：
       - `event.ctrlKey && event.shiftKey && !event.altKey && !event.metaKey`:
         - `key === "c"`: `event.preventDefault()`；若 `term.hasSelection()` 执行 `void copyTerminalSelection(...)`；返回 `false`。
         - `key === "v"`: `event.preventDefault()`；若 `!ended && writable` 执行 `void pasteIntoTerminal(...)`；返回 `false`。
       - 其他组合（包括普通 `Ctrl+C`、`Ctrl+K`、`Ctrl+Shift+K`）一律返回 `true`（普通 `Ctrl+C` 继续发往 PTY；全局快捷键由外层监听处理）。
     - **macOS（`platform === "darwin"`）**：
       - `event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey`:
         - `key === "c"`:
           - 若 `nativeMenuOwnsShortcuts`（macOS Electron 桌面端，原生 Edit 菜单负责触发 `copy`）或由浏览器原生处理：返回 `false`（**不调用 `event.preventDefault()`**，避免阻断原生 `copy` 事件），若需要复制后清选区可在 `copy` 事件或非原生环境执行 `copyTerminalSelection`。具体建议：
             - `nativeMenuOwnsShortcuts === true`：返回 `false` 不 `preventDefault()`，让原生菜单触发 DOM `copy`/`paste`，并在容器上仅对成功复制后的 `copy` 事件做轻量 `clearSelection()`（或保持简单一致）；
             - `nativeMenuOwnsShortcuts === false`（macOS 浏览器 Web UI）：`key === "c"` 时若 `term.hasSelection()`，直接 `event.preventDefault(); void copyTerminalSelection(...)` 返回 `false`；`key === "v"` 返回 `false` 不 `preventDefault()` 让浏览器原生 `paste` 事件喂给 xterm 的隐藏 textarea（避免触发浏览器多余的 `clipboard-read` 权限弹窗，也绝不双粘贴！）。
         - `key === "v"`: 返回 `false`（**不调用 `event.preventDefault()`**），由原生 Edit 菜单 / 浏览器原生 `paste` 事件喂给 xterm，避免向 PTY 写入 `v` 且绝不双粘贴。
         - `key === "k"`: 返回 `true` / 不拦截（由 macOS 菜单栏 `view.commandPalette` 接管）。

2. **`apps/renderer/src/TerminalContextMenu.tsx`**（统一终端右键菜单 UI）
   - Props：
     - `point: { x: number; y: number }`
     - `url?: string | null`（悬停链接快照，右键那一刻捕获，不随鼠标移入菜单后 `hoveredLink` 变 `null` 而消失！）
     - `hasSelection: boolean`（打开菜单瞬间捕获）
     - `canPaste: boolean`
     - `pasteDisabledReason?: string`
     - `onCopy(): void`
     - `onPaste(): void`
     - `onSelectAll(): void`
     - `onClear(): void`
     - `onClose(restoreFocus?: boolean): void`（默认 `true`）
   - 渲染结构：
     - `createPortal(<div ref={menuRef} className="menu title-menu-popover terminal-context-menu" role="menu" aria-label={t("terminal.contextMenu.aria")} style={{ top: anchor.top, left: anchor.left }} ...>, surface.body)`
     - 使用 `useRowMenuAnchor(true, point, surfaceWindow(surface))` 实现贴光标定位、屏幕边缘钳制、resize/scroll 校正。
     - 链接分组（仅当 `url` 存在时渲染）：
       - `MenuItem` icon=`"globe"`：在内置浏览器打开 → 调用 `routeBrowserLink(url, true)`，返回 `false` 时经 `pushGlobalToast({ message: t("terminal.contextMenu.managedBrowserUnavailable"), icon: "alert" }, surface)` 提示并恢复终端焦点；成功时 `onClose(false)`，保留浏览器面板焦点。
       - `MenuItem` icon=`"external"`：在系统浏览器打开 → `surfaceWindow(surface).open(url, "_blank", "noopener,noreferrer")`，`onClose(false)`。不根据 `window.open()` 返回 `null` 判断失败，Electron 新窗口守卫可返回 `null` 并通过 `openExternal` 打开系统浏览器。
       - `MenuItem` icon=`"link"`（或 `"copy"`）：复制链接 → `copyTextWithToast(url, surface, ...)`，`onClose()`。
       - `<div className="menu-sep" />`
     - 终端基础分组：
       - `MenuItem` icon=`"copy"` `kbd={formatShortcut(TERMINAL_COPY_SHORTCUT)}` `disabled={!hasSelection}`：复制
       - `MenuItem` icon=`"doc"` 或 `"clipboard"`（检查 `icons.tsx` 现有图标，见注*）`kbd={formatShortcut(TERMINAL_PASTE_SHORTCUT)}` `disabled={!canPaste}` `title={pasteDisabledReason}`：粘贴
       - `MenuItem`（无 icon 或统一对齐）：全选（无 `kbd`）
       - `<div className="menu-sep" />`
       - `MenuItem` icon=`"trash"`：清屏（无 `kbd`，复用 `t("terminal.clear")`）
     - *图标说明*：`apps/renderer/src/icons.tsx` 中现有可用图标包含 `globe`、`external`、`link`、`copy`、`doc`、`trash`、`terminal` 等；如需贴合菜单视觉，可在 `icons.tsx` 增补标准 16×16 stroke `clipboard` 图标（或复用现有语义清晰图标），并保持纯 stroke 规范。
   - 事件、焦点与单实例协调：
     - 派发并监听自定义单实例事件（如 `omp:terminal-context-menu-open`），保证打开新终端菜单时自动关闭旧菜单。
     - 菜单容器 `onMouseDown`：`event.preventDefault(); event.stopPropagation()`，确保鼠标点击菜单项时不丢失 xterm 选区；`onClick`：`event.stopPropagation()`；`onContextMenu`：`event.preventDefault(); event.stopPropagation()`。
     - 监听 `surfaceWindow(surface)` 的 `mousedown` / `pointerdown` / `contextmenu`（捕获阶段，点击菜单外关闭）、`keydown`（`Escape` 阻止冒泡并关闭、`Tab` 关闭、`ArrowDown`/`ArrowUp`/`Home`/`End` 在未禁用的 `button:not(:disabled)` 间循环移动焦点）、`blur`（关闭）。
     - 关闭回调默认恢复 `term.focus()`；`Escape`、复制、粘贴、全选、清屏、复制链接及内置浏览器打开失败沿用默认值。外部点击、`Tab`、`blur`、其他菜单打开及成功打开内置/系统浏览器时传 `false`，避免抢回目标焦点。

3. **在 `TerminalPane.tsx` 与 `TmuxWindowView.tsx` 中接入**
   - 抽取一个轻量的自定义 Hook（例如 `useTerminalSurfaceMenu`，放在 `TerminalContextMenu.tsx` 或 `terminalInteractions.ts` 旁），统一向 `XtermScreen` 和 `TmuxPaneScreen` 提供：
     - `onContextMenu` 处理器（读取 `settings.terminalRightClickBehavior`、`term.modes.mouseTrackingMode`、`term.hasSelection()`、`hoveredLink.current`、`writable`、`ended`）；
     - `attachTerminalShortcuts` 生命周期绑定（随 xterm host 准备就绪绑定，通过 ref 保持最新上下文）；
     - 渲染 `<TerminalContextMenu ... />`（替代原有的 `<BrowserLinkMenu ... />`）。
   - `XtermScreen` 传入：`ended={session.status === "ended"}`、`writable={writable}`、`pasteDisabledReason`（区分「终端已结束」与「当前为只读视图，需先接管控制权」）。
   - `TmuxPaneScreen` 传入：`ended={ended}`、`writable={!ended}`、`pasteDisabledReason`（区分 tmux 已断开/窗格已结束）。
   - **关键细节**：右键触发时立刻把 `hoveredLink.current` 和 `term.hasSelection()` 拍成快照存入 `menuState`，避免鼠标从终端移到菜单上时 `leave` 回调清空 `hoveredLink.current` 导致菜单条目跳变。

4. **Desktop 安全基线（`apps/desktop/src/security.ts`）**
   - 在 `RENDERER_PERMISSION_MATRIX` 添加 `"clipboard-read": true`。
   - 更新上方注释：把 `clipboard-read` 从「Deliberately denied」移到「Evidence for the grants」，注明调用点为 `apps/renderer/src/terminalInteractions.ts` 的 `navigator.clipboard.readText()`（终端右键菜单与快捷键粘贴）。
   - 更新 `apps/desktop/test/security.test.ts`：
     - 在 `permissions are granted one by one, never as a wildcard` 中把 `"clipboard-read"` 移入允许断言，并更新 `Object.keys(RENDERER_PERMISSION_MATRIX).sort()` 期望为 `["clipboard-read", "clipboard-sanitized-write", "local-fonts", "media"]`。
     - 在 `permissions are denied for untrusted documents even when allow-listed` 中补上 `decide("clipboard-read", url) === false`。
     - 在 `the permission check handler agrees with the request handler` 中补上 `ask("clipboard-read", "file://") === true` 与非信任源拒绝断言。

5. **本地设置、设置页 UI、搜索与预览隔离**
   - `apps/renderer/src/settings/appSettings.ts`：
     - `export type TerminalRightClickBehavior = "menu" | "copyPaste";`
     - `AppSettings` 新增 `readonly terminalRightClickBehavior: TerminalRightClickBehavior;`
     - `DEFAULT_APP_SETTINGS` 新增 `terminalRightClickBehavior: "menu"`
     - `parseStoredSettings` 使用 `pick(value.terminalRightClickBehavior, ["menu", "copyPaste"] as const) ?? DEFAULT_APP_SETTINGS.terminalRightClickBehavior`
   - `apps/renderer/src/preview/settingsPreview.ts`：
     - `PREVIEW_APP_SETTINGS` 新增 `terminalRightClickBehavior: "menu"`
   - 新增 `apps/renderer/src/settings/TerminalSettings.tsx`：
     - 接收 `{ ctl: SettingsCtl }`，通过 `ctl.app.terminalRightClickBehavior`、`ctl.updateApp`、`ctl.resetApp(["terminalRightClickBehavior"])` 读写。
     - 使用 `SettingSection`（标题 `t("settings.terminal.section")`）、分节顶部 `.set-toolbar` 中右对齐的恢复默认值按钮、`SettingRow`（含 `source={appSource(ctl.app, "terminalRightClickBehavior")}`）与 `AppSelect`（选项 `menu` / `copyPaste`）。
     - 不碰 `terminalTmuxCloseAction`。
   - `apps/renderer/src/SettingsPage.tsx`：
     - 在 `legacyGroupContent("files")` 和 `groupContent("files")` 两个分支顶部均挂载 `<TerminalSettings ctl={ctl} />`（紧邻 `<FileViewerSettings />`）。
   - `apps/renderer/src/settings/catalog.ts`：
     - 在 `files` 分组添加搜索词条（`id: "terminal.rightClick"`，`targetZh`/`targetEn` 匹配 `SettingRow` label 或 `SettingSection` 标题，关键词覆盖 `terminalRightClickBehavior right click context menu copy paste terminal 右键 复制 粘贴 上下文菜单 集成终端`）。

---

## 3. 国际化（i18n）键规划

在 `apps/renderer/src/i18n/locales/zh.ts` 与 `en.ts` 对称新增（均经 `useI18n()` 读取，复用既有 `terminal.clear`）：

| Key | 中文（`zh.ts`） | 英文（`en.ts`） |
|---|---|---|
| `terminal.contextMenu.aria` | 终端菜单 | Terminal menu |
| `terminal.contextMenu.openManagedBrowser` | 在内置浏览器打开 | Open in managed browser |
| `terminal.contextMenu.openSystemBrowser` | 在系统浏览器打开 | Open in system browser |
| `terminal.contextMenu.copyLink` | 复制链接 | Copy link |
| `terminal.contextMenu.managedBrowserUnavailable` | 当前连接不支持内置浏览器 | Managed browser unavailable for this connection |
| `terminal.contextMenu.copy` | 复制 | Copy |
| `terminal.contextMenu.paste` | 粘贴 | Paste |
| `terminal.contextMenu.selectAll` | 全选 | Select All |
| `terminal.contextMenu.pasteDisabledEnded` | 终端已结束，无法粘贴 | Terminal has ended; cannot paste |
| `terminal.contextMenu.pasteDisabledReadOnly` | 当前为只读视图，接管控制权后可粘贴 | Read-only view; take control to paste |
| `terminal.contextMenu.copyFailed` | 无法写入剪贴板 | Could not write to clipboard |
| `terminal.contextMenu.pasteFailed` | 无法读取剪贴板，请使用快捷键粘贴 | Could not read clipboard; use keyboard shortcut to paste |
| `settings.terminal.section` | 集成终端 | Integrated terminal |
| `settings.terminal.reset` | 恢复终端默认值 | Reset terminal settings |
| `settings.terminal.rightClickBehavior` | 鼠标右键行为 | Right-click behavior |
| `settings.terminal.rightClickBehaviorDesc` | 控制在终端屏幕点击鼠标右键时的动作。TUI 开启鼠标上报时，按住 Shift + 右键可强制触发。 | Controls what happens when right-clicking in the terminal screen. Hold Shift + right-click to bypass TUI mouse reporting. |
| `settings.terminal.rightClickMenu` | 弹出上下文菜单 | Open context menu |
| `settings.terminal.rightClickCopyPaste` | 有选区即复制，无选区即粘贴 | Copy selection, or paste when nothing is selected |

---

## 4. 实施阶段划分

- **M1：Desktop 安全基线与测试**
  - 修改 `apps/desktop/src/security.ts` 与 `apps/desktop/test/security.test.ts`，放行 `"clipboard-read"` 并验证受信任/非信任边界。
- **M2：本地设置、设置页 UI、搜索与 i18n**
  - 更新 `appSettings.ts`、`settingsPreview.ts`、`catalog.ts`、`zh.ts`、`en.ts`；新增 `TerminalSettings.tsx` 并接入 `SettingsPage.tsx` 新/旧两条 `files` 分支。
- **M3：终端交互内核与统一右键菜单**
  - 新增 `terminalInteractions.ts` 与 `TerminalContextMenu.tsx`（含链接组、基础四项、TUI 鼠标上报协同、剪贴板读写与错误 toast、快捷键拦截、焦点恢复、单实例与键盘导航、多文档 surface 支持）。
- **M4：接入 `TerminalPane.tsx` 与 `TmuxWindowView.tsx`**
  - 在 `XtermScreen` 与 `TmuxPaneScreen` 中替换旧 `BrowserLinkMenu` 逻辑为统一右键菜单 + 快捷键绑定；确认无残留无用样式或导入。
- **M5：回归测试、门禁检查与索引更新**
  - 更新 `TerminalPane.test.tsx` 与 `TmuxWindowView.test.tsx` 的 xterm mock，补齐完整行为回归测试与设置页/预览隔离/中英切换测试；按需更新 `doc/feature-index.md` 的终端条目描述；跑通门禁检查。

---

## 5. 测试与验证清单

### 5.1 自动化回归覆盖点

1. **Desktop 安全测试**（`apps/desktop/test/security.test.ts`）：
   - `clipboard-read` 在受信任主文档与 dev server 放行；
   - 非信任来源（其他 `file://`、外部 `https://`、`omp-artifact://`、`omp-graphics://` 等）均拒绝 `clipboard-read`；
   - `setPermissionCheckHandler` 与 `setPermissionRequestHandler` 一致。
2. **终端右键菜单（默认 `menu` 模式）**：
   - 无选区右键打开菜单：「复制」禁用，「粘贴」「全选」「清屏」可用；
   - 有选区右键点击「复制」：调用 `clipboard.writeText`，成功后调 `term.clearSelection()` 与 `term.focus()`；写入失败保留选区并弹 toast；
   - 点击「粘贴」：调用 `clipboard.readText` 并将文本传给 `term.paste`，随后 `term.focus()`；已结束或只读（`!writable`）时禁用并含原因 tooltip；读取失败弹 toast；空剪贴板不调用 `term.paste`；
   - 点击「全选」调 `term.selectAll()`，点击「清屏」调 `term.clear()`；
   - `Escape` 关闭菜单并恢复终端焦点；外部点击、`Tab`、窗口 `blur`、其他菜单打开关闭菜单时不抢回终端焦点；方向键上下移动焦点。
3. **链接合并**：
   - 悬停 URL 右键打开统一菜单，顶部展示 3 个链接项 + 分隔线 + 终端四项；菜单打开后即使链接 hover 离开仍保留该 URL 快照；复制链接后恢复终端焦点；内置浏览器不可用时提示并恢复终端焦点，成功打开内置/系统浏览器时保留目标焦点。
4. **`copyPaste` 模式**：
   - 有选区右键直接复制并清空选区，不弹菜单；
   - 无选区 + 悬停 URL 右键打开统一菜单；
   - 无选区 + 非链接右键直接粘贴；只读/已结束时不写入并给出提示。
5. **TUI 鼠标上报**：
   - `term.modes.mouseTrackingMode !== "none"` 时普通右键仅 `preventDefault()`，不弹菜单也不触发复制/粘贴；
   - `Shift + 右键` 强制触发当前右键行为（`menu` 与 `copyPaste` 均验证）。
6. **tmux 分屏窗格（`TmuxWindowView.test.tsx`）**：
   - `TmuxPaneScreen` 共享右键菜单、链接合并、`copyPaste`、鼠标上报让位及结束态粘贴禁用；另一个窗格打开菜单时不抢回旧终端焦点，`Escape` 归还当前窗格焦点。
7. **键盘快捷键**：
   - Windows/Linux：`Ctrl+Shift+C` 复制选区并清选区（返回 `false`）、`Ctrl+Shift+V` 粘贴（返回 `false`）、普通 `Ctrl+C` 返回 `true` 不拦截、`Ctrl+K` 不拦截；
   - macOS：`⌘K` 不拦截；`⌘C`/`⌘V` 返回 `false` 且不引起双粘贴；菜单 `kbd` 按平台显示 `Ctrl ⇧ C` / `Ctrl ⇧ V` 或 `⌘C` / `⌘V`，全选和清屏不显示 `kbd`。
8. **设置页、预览隔离与国际化**：
   - 「工具与终端」页签（真实与预览模式）均可修改并重置「终端右键行为」，预览模式不写真实 `localStorage`；
   - 设置搜索命中并定位；
   - 已挂载终端/设置页面执行 `zh → en → zh` 切换即时更新文案且不重置终端状态；`i18n.test.ts` 通过。

### 5.2 验证命令

若本机存在 `.tools/build-cache/run.cjs`，优先经它执行（将临时缓存落在项目盘，避免写 C 盘）：

```bash
# 1. Desktop 安全与构建
node .tools/build-cache/run.cjs npm run check -- --only desktop --suite security

# 2. Renderer 精准回归（含新增测试文件）
node .tools/build-cache/run.cjs npm run check -- --only renderer --suite TerminalPane --suite TmuxWindowView --suite i18n --suite SettingsPage --suite terminalInteractions --suite TerminalContextMenu

# 3. 完整默认检查门禁（arch + selects + motion + types + packages + renderer 核心套件）
node .tools/build-cache/run.cjs npm run check
```

2026-12-10 执行结果：Desktop `security` 切片通过（安全套件 38 项）；Renderer 四个既有套件及新增 `terminalInteractions`、`TerminalContextMenu` 套件通过；完整默认检查通过（192.7 秒）。

2026-12-10 审查后体验修补：菜单关闭按路径决定是否归还终端焦点，避免外部控件、浏览器与其他窗格焦点被抢回；终端设置重置按钮统一到分节顶部 `.set-toolbar`。补齐普通终端、tmux、独立 surface 与单实例协调的焦点回归后，上述六套 Renderer 专项检查通过（114.7 秒）；`node .tools/build-cache/run.cjs npm run check -- --fast` 通过（31.0 秒），覆盖 `protocol-mirror`、`arch`、`selects`、`motion` 与全部 14 包编译。

本机缓存将临时夹具放在仓库的 `tmp/build-cache/temp` 下，未初始化 Git 的 Time Travel 夹具会误识别上层仓库并被其忽略规则排除。完整检查在验证进程中设置下列 Git ceiling 后通过；缓存和临时文件仍位于项目盘，不修改产品源码或本机持久配置：

```bash
export GIT_CEILING_DIRECTORIES="D:/Project/omp-studio/tmp/build-cache/temp"
node .tools/build-cache/run.cjs npm run check
```

### 5.3 需在交付说明中如实记录的外部手工复核项

- 真实 Electron 打包态（`file://` 协议）下的右键粘贴 `navigator.clipboard.readText()`；
- 独立 Pin 浮窗与 Dock 全屏态下的终端右键定位、`Escape` 不退全屏与剪贴板读写；
- macOS 实机下 `⌘C` / `⌘V` 与原生 Edit 菜单协作不双粘贴、`⌘K` 仍打开命令面板；
- 真实 TUI（如 `vim` / `htop` / 远端 `tmux`）中普通右键与 `Shift + 右键` 的手感验证；
- 独立 Web UI（非 HTTPS 局域网 / localhost）下剪贴板读取与降级提示。
