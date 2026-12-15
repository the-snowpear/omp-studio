# OMP Studio 窗口化架构升级 · 单工作树端到端执行提示词

配套架构与规格文档：[doc/windowing-architecture-upgrade-plan.md](windowing-architecture-upgrade-plan.md)

适用方式：在**单个独立工作树 / 分支**中交给一名执行 Agent，从基线采集到全部模块收尾一气呵成完成（按里程碑做干净的阶段提交，随时可回溯）。

---

## 可直接复制的启动提示词

```markdown
你将在当前工作树中，端到端完成 OMP Studio 窗口化、拖动、吸附与原生浮窗体系的完整架构升级。

先阅读以下两份文档建立全局上下文：
1. `AGENTS.md`（仓库协作约定、架构/动效/国际化门禁，以及本机 `.tools/build-cache/run.cjs` 缓存包装用法）
2. `doc/windowing-architecture-upgrade-plan.md`（完整的现状根因基线、五大模块设计与验收标准）

### 产品与体验目标（不可妥协的北极星）
技术实现细节和代码组织你可以按最佳工程判断自主微调，但以下 7 条产品体验决策已与负责人锁定，必须全部兑现：
1. **Windows 11 / VS Code 式吸附预览**：被拖窗口始终 1:1 刚性贴在光标下，落点仅显示独立半透明高亮框，邻居窗口松手前纹丝不动、不形变。
2. **多浮窗不误合并**：仅拖到目标浮窗的 34px 标题栏/标签条才触发合并；划过浮窗正文自由穿过（同时保留 Z 序遮挡，不可穿透上层正文点中下层标题栏或背后的停靠区）；按住 `Ctrl/Cmd` 临时禁用吸附。
3. **输入框胶囊防误触**：拖对话窗或文件经过底部输入框时，仅光标进入真实文本编辑区且低速或短暂停留（~110ms）才变形成胶囊；快速划过或经过工具栏按钮不触发。
4. **右侧清晰分区**：画布最右边缘（~16px）归窗口右分屏吸附，对话工具轨主体归卡片停靠/排序；废弃遇 1px 抖动即清零的 160ms 静止等待。
5. **视觉保真绝对优先**：拖动和缩放期间**不得**为了帧率去关壁纸毛玻璃（`backdrop-filter`）、弱化浮窗阴影或冻结/裁剪终端、CodeMirror、对话虚拟列表的实时重排（低配/软合成继续走既有 `data-perf-tier="L2/L3"`）。所有性能提速都应对用户视觉无感知。
6. **全场景活体保真**：拖动已有浮窗以及从停靠区/标签条/工具轨/顶栏撕出单个标签、卡片或主对话时，全程实时展示完整活体正文画面（仅未打开的新文件/胶囊用轻量壳）；拖动内置托管网页（`ManagedBrowserPane`）时展示网页静帧画面而非退回图标占位卡。
7. **独立弹出系统窗口（`NativeFloat`）原生化**：Windows 11 升级为 `titleBarStyle: "hidden"` + `titleBarOverlay`（原生圆角、DWM 阴影、原生 Snap Layouts 与主题变色同步），macOS 升级为原生红绿灯，Linux 按 X11/Wayland 能力自动探测并优雅降级；同时彻底消除拖动期 32ms IPC 回写卡顿。

### 推荐推进顺序（同一工作树内按里程碑分步提交，每步保持绿灯）
你可以按自己最顺手的节奏组织提交，建议沿以下 5 个里程碑推进，避免一次性改动过大难以定位回归：
1. **M0 · 基线与高 ROI 止血**：先在 `apps/renderer/src/workbench-perf-entry.tsx` 补齐窗口自由拖动与穿越热区的 LoAF 基准并记录改造前数据；随后修掉 `gestures.ts` / `conversationWorkspace/drag.ts` 的每帧 `dockReducer` 缓存击穿、`pointerDrag.ts` / `beginDockResize` 的 `setPointerCapture` 与内嵌表面护盾、浮窗合并黑洞与 `DockTabs` `floatingId` 瞬移、`snap.ts` 热区与缩放边宽、`.cw-sidebar-slot` 的 `is-resizing` 120ms 过渡滞后与侧栏/右/底栏 rAF 合并、`TerminalPane` `cols/rows` 去重，以及 `floating-windows.ts` 250ms 尾防抖 + bounds 去重。
2. **M1 · 热冷分离统一交互引擎 + 活体拖拽 + 幽灵预览**：统一拖拽控制器（可插拔 `DropZoneProvider`，为后续画板留口）、已有浮窗本体 `translate3d`、撕出单 Tab/单卡/主对话的零 React 命令式活体载体（起手 `moveBefore()` 承接活体、热路径纯 `translate3d`）、带 Z 序 `BodyOccluder` 与容器 `scroll` 增量失效的内存 `SpatialHitIndex`（热路径清零 `elementsFromPoint` / `flushSync` / 强制回流）、独立半透明 `DropGhostOverlay`，以及左/轨卡片离散索引 `translateY` 让位。
3. **M2 · `moveBefore()` 全区域渐进内嵌与宿主统一**：按 浮窗 → 右/底栏 → 左栏 推进 `PanelHosts` 同文档原子内嵌，引入非 `display: none` 的同帧瞬态中转层保护 `DockFullscreen`/换槽的滚动与焦点，扩展全区域 `rememberScroll`/`pendingScroll` 与左栏 `attachRailScroll`，理顺 `NativeFloat` 子窗内嵌与关闭回收，并清理冗余的 `document.body` 全树 `MutationObserver`。
4. **M3 · Electron 原生面升级**：完成 `NativeFloat` 三平台原生边框与主题同步（`platform/window-chrome.ts`、`floating-windows*`、`main.ts`、`WindowFrame`），以及 `ManagedBrowserPane` 预缓存静帧拖拽交接（扩展 `studio-protocol` 的 `ManagedBrowserApi.snapshot?` + `managed-browser*` + `useBrowserPresentation`）。
5. **M4 · 四级订阅解耦与收尾验证**：自上而下打通 `asView` `WeakMap` + `WorkspaceContents` 切片 → `DockStore.bindWindows` 按 `documentId` 过滤 + `dockReducer` CoW → 拆离 `DockProvider` 顶层全量订阅与 `dynamicKey` → `useDockSelector` 迁移 `AppShell` 等核心组件；最后重跑 LoAF 基准并做全量回归验收。

### 几个已踩明的隐蔽坑（帮你省掉排查时间）
- **`DockModalFocus` 选择器陷阱**（`apps/renderer/src/dock/DockRegions.tsx` L979 & L992）：浮窗内嵌后既要去重 `[frame(), host]` 的重复聚焦收集，也必须把 L979 的 `[data-dock-modal][aria-owns="${host.id}"]` 改为优先 `host.closest("[data-dock-modal]")`，否则去掉 `aria-owns` 后模态焦点陷阱会静默失效。
- **内置浏览器截帧陷阱**：绝不要调用 `DesktopManagedBrowser.capture()`（内部会 `contents.debugger.attach("1.3")` 干扰 DevTools/Agent），请用轻量的 `live.view.webContents.capturePage()` + JPEG 低频预缓存（每活页至多 1 张，关页即清）。
- **静态浮窗包含块**：静态 `.dock-float` 不可常驻 `transform` / `will-change: transform` / `contain: paint|layout|strict`，否则会破坏 `AppSelect` / CodeMirror Tooltip 的 `position: fixed` 定位；仅拖动期临时加、落手同步清。
- **跨平台 `moved`/`resized`**：Electron 的 `moved`/`resized` 不支持 Linux，且 macOS 上 `moved` 等同 `move`；统一用 250ms 尾防抖 + 相等去重，仅 `win32` 额外监听 `moved`/`resized` 提前 flush。
- **瞬态中转层尺寸**：同帧交接中转层用 `visibility: hidden; width: 0; height: 0; overflow: hidden` 并临时锁住宿主原像素宽高，不要用 `inset: 0` 避免被瞬时测成全屏尺寸；`LiveDragCarrier` 热路径只单向写 `transform`，不要学 `capsuleGhost.ts` L72 写后同步读 `getBoundingClientRect()`。

### 交付与验证
- 遵守 `AGENTS.md`：涉及用户可见文案同步提供中英文；动效与过渡遵守 `scripts/check-renderer-motion.mjs`；架构与校验边界遵守 `scripts/architecture.test.mjs`；测试聚焦用户可感知行为与真实回归。
- 优先通过 `.tools/build-cache/run.cjs`（如本机存在）验证：每个里程碑跑对应切片，最终全量通过 `npm run check -- --production`、`npm run test:tooling` 以及 `dock/`、`conversationWorkspace/`、`browser/`、`apps/desktop/test/floating-windows.test.ts` 相关测试。
- 完成后给出简明总结：每个里程碑的提交概览、LoAF 改造前后数据对照、通过的验证命令，以及需要真机补测的跨平台项（macOS / Linux X11&Wayland / Win11 多 DPI）。
```
