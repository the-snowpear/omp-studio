# OMP Studio 窗口化、拖动与吸附体系架构升级方案

日期：2026-12-12  
适用范围：`apps/renderer/src/dock/`、`apps/renderer/src/conversationWorkspace/`、`apps/renderer/src/sidebar/`、`apps/renderer/src/layout/`、`apps/renderer/src/browser/`、`apps/desktop/src/`、`packages/studio-protocol/src/contracts/managed-browser.ts`  
配套执行提示词：[windowing-architecture-upgrade-worker-prompts.md](windowing-architecture-upgrade-worker-prompts.md)  
关联文档：[AGENTS.md](../AGENTS.md)、[doc/feature-index.md](feature-index.md)、[doc/dock-panel-guidelines.md](dock-panel-guidelines.md)、[docs/performance.md](../docs/performance.md)

---

## 1. 背景、定位与已锁定的产品决策

OMP Studio 的窗口化体系当前面临**性能掉帧**与**交互手感冲突**两类结构性问题，根源在于「热路径 React 同步提交 + 分离式外置宿主逐帧回流 + 过宽且互相打架的热区几何 + 活体邻居实时形变预览 + 多层状态订阅扇出 + Electron 原生面高频回写」。

架构选型结论：**不引入 Dockview / FlexLayout / Golden Layout 等第三方停靠库**（见 [doc/dock-panel-guidelines.md](dock-panel-guidelines.md) 既有边界与本项目单对话零外框 ↔ MDI、工具轨三态、`fitWorkbench()` 窄窗退让、窗口 ↔ 胶囊变形、Electron `WebContentsView`/弹出窗等定制深度），保留现有领域模型与持久化格式，对自研窗口内核实施靶向分层重构。

### 1.1 已确认的产品与体验决策（硬性验收基线，实施阶段不得擅自退让）

| 编号 | 产品决策项 | 锁定结论 | 对技术架构的硬约束 |
|---|---|---|---|
| **D1** | 边缘分屏吸附预览 | **Windows 11 / VS Code 风格**：被拖窗口 1:1 刚性贴在光标下，目标区出现独立半透明落点高亮框，邻居窗口松手后才重排 | 废除 `previewWindowLayout()` 逐帧改写邻居真实 DOM 与 `DockDragPreview` 吸附形变动画 |
| **D2** | 多浮窗标签合并规则 | **仅拖到目标浮窗 34px 标题栏 / 标签条才触发合并**；划过浮窗正文自由穿过；按住 `Ctrl/Cmd` 临时禁用全部吸附/合并 | 从浮窗根部移除整窗正文合并命中，并在 `SpatialHitIndex` 中实现自顶向下的 `BodyOccluder` 防穿透遮挡 |
| **D3** | 拖向底部输入框变胶囊 | **仅光标进入真实文本编辑区且满足低速或短暂停留（约 100–120ms）**才变形成上下文胶囊；快速划过或经过工具栏按钮不触发 | 缩小命中盒至文本编辑区（`.cm-content` / `editor`），叠加进入速度与停留门控 |
| **D4** | 右侧工具轨 vs 窗口分屏 | **清晰空间分区**：紧贴画布最右缘（16px）触发窗口右分屏，落入工具轨卡片区触发工具卡片停靠/排序；取消遇抖动清零的 160ms 静止等待 | 在 `SpatialHitIndex` 中硬切右侧水平分区，删除 `WINDOW_EDGE_DWELL` 0px 静止重置逻辑 |
| **D5** | 拖动/缩放期视觉保真 | **视觉保真优先**：拖动与缩放期间**不关闭壁纸玻璃模糊（`backdrop-filter`）、不弱化浮窗阴影、不冻结/裁剪终端/编辑器/长对话的实时重排**；所有提速必须做到用户视觉无感知 | 严禁在 `body[data-window-interacting]` 下剥离 L0/L1 用户的阴影或毛玻璃（软件合成/低配沿用既有 `data-perf-tier="L2/L3"`）；缩放期保持活体实时重排，只消除冗余 IPC、强制同步回流与过渡延迟 |
| **D6** | 独立弹出系统窗口（`NativeFloat`） | **高优先级原生化**：尽早在 Windows / macOS 上提供与主窗口一致的原生系统边框体验（Win11 原生圆角、DWM 阴影、原生 Snap Layouts；macOS 原生红绿灯），Linux X11/Wayland 自动能力探测与优雅降级 | 将 `NativeFloat` 原生化从 P2 提升至高优 **P1c**，复用主窗 `windowChromeOptions()` 与 `titleBarOverlay` 链路，并彻底修复 32ms IPC 回写卡顿 |
| **D7** | 全场景活体视觉保真 | **拖动已有浮窗、从停靠区/标签条/工具轨/顶栏撕下单个标签、卡片或主对话时，全程实时展示完整活体正文画面**；**拖动内置网页（`ManagedBrowserPane`）时优先显示网页静帧画面**，不退回单调的图标占位卡 | 已有浮窗走本体 GPU `translate3d`；撕出单标签/单卡/主对话走零 React 命令式 **`LiveDragCarrier`**（起手一次 `moveBefore()` 原子承接活体，全程仅写 `translate3d`）；内置网页在 **P1c** 落地 `capturePage()` 预缓存静帧交接 |

---

## 2. 现状架构与源码根因基线

经全链路源码审计，当前窗口化子系统存在以下已定位根因（全部核实到具体文件与行号）：

| 类别 | 关键文件与位置 | 精确根因 |
|---|---|---|
| 自由拖动每帧深拷贝 | `apps/renderer/src/dock/gestures.ts` (L317–340)、`dock/model.ts` (L11, L70–85, L363–588) | 自由浮窗拖动将动态鼠标坐标写入 `hit.target.rect` 并 `JSON.stringify(hit.target)` 作为 `projectionKey`，导致缓存 0% 命中，每帧执行 `copy(layout)` + `dockReducer` + `same()` 全量序列化比对 + `flushSync` |
| 对话窗悬停 Dock 无缓存 | `apps/renderer/src/conversationWorkspace/drag.ts` (L146–153) | 对话窗拖过 Dock 区域时无任何缓存键，每帧无条件调用 `dockReducer` 与 `measureCardPlacement()`（临时改写 `host.style.width` 强制回流） |
| 单帧强制回流风暴 | `dock/windowDrag.ts` (L48)、`dock/DockDragPreview.tsx` (L51–159)、`dock/windowProjection.ts` (L5–26)、`conversationWorkspace/LayoutPreview.tsx` (L8–30)、`dock/hosts.ts` | 每帧交错执行 `restoreWindowPreview()` → 2–3 次 `elementsFromPoint()` → `previewWindowLayout()` → `flushSync` → 双 `useLayoutEffect` 读 `getBoundingClientRect()` + `hosts.flush()`；WAAPI 吸附动画期间每帧轮询 `hosts.flush()` 强迫外置正文按中间态宽高反复重排 |
| 分离式宿主与观察器扇出 | `dock/hosts.ts` (L167, L309–321)、`dock/DockRegions.tsx` (L1058–1063) | 仅展开态 Rail 启用了 `moveBefore()`；浮窗/右/底/左栏正文外置在 `body > .dock-host-layer` (`position: fixed`) 靠 `measure()` 追帧；每个对话的 `PanelHosts` 与 `DockFloatingLayer` 各自在 `document.body` 挂子树 `MutationObserver` |
| 指针捕获与 rAF 镜像缺口 | `dock/pointerDrag.ts` (L26–80)、`dock/gestures.ts` (L436–450)、`sidebar/AppSidebar.tsx` (L418–513)、`layout/useWorkbenchResizers.ts` (L33–129) | `pointerDrag.ts` 与 `beginDockResize` 有 rAF 但缺 `setPointerCapture` 且 `window.blur` 直接 `cancel()`，无 iframe/WebContentsView 指针护盾；`AppSidebar` 与 `useWorkbenchResizers` 有 `setPointerCapture` 但缺 rAF 合批 |
| 热区冲突与缩放发粘 | `dock/DockRegions.tsx` (L451, L458, L959)、`conversationWorkspace/Workspace.tsx` (L408)、`dock/snap.ts` (L106–138)、`dock/gestures.ts` (L25–26, L285)、`composer/composerDrop.ts` (L26–67)、`conversationWorkspace/workspace.css` (L6)、`App.css` (L513–515, L605–612) | 浮窗根元素挂 `data-dock-group` 致 100% 正文成合并黑洞；吸附区在 1280×800 占 28.6%（292,864 px²）+ 24px 滞回；右缘 160ms 停留遇 0px 抖动清零；Composer 覆盖整张卡片无门控；`DockTabs` 未传 `floatingId` 导致拖单标签起手瞬移；缩放边总宽 6px（外探 3px）偏窄；`.cw-sidebar-slot` 的 120ms `width` 过渡未被 `body.is-resizing` 关闭 |
| 四级订阅链级联重渲染 | `conversationWorkspace/store.ts` (L20, L151–154)、`Workspace.tsx` (L63–64, L325)、`shellBridge.ts` (L55–63)、`dock/store.ts` (L303–311)、`dock/DockContext.tsx` (L51–85, L111)、`workbench/AppShell.tsx` (L238–239) | `asView` 每次重建新对象击穿 `shellBridge.sameRegion()`；每个对话 `localDock` 全量订阅全局 `WorkbenchWindows` 无归属过滤；`DockProvider` 顶层全量订阅且每帧 `JSON.stringify` 算 `dynamicKey`；4,235 行 `AppShell.tsx` 直接消费全量 `useDock()` |
| 重型终端与原生面开销 | `TerminalPane.tsx` (L278–291)、`browser/useBrowserPresentation.ts` (L62–75)、`apps/desktop/src/floating-windows.ts` (L88, L105–110)、`dock/NativeFloat.tsx` (L115, L138) | `TerminalPane` 未比对 `cols/rows` 是否变化即发 `api.resize` IPC；`ManagedBrowserPane` 拖动进入预览立刻置 `visible: false` 退回图标占位卡且无静帧通道；`floating-windows.ts` 以 `frame: false` 创建独立窗并在拖动期每 32ms IPC 回写主窗 Store 触发重渲染与 `hosts.flush()` |

---

## 3. 目标架构蓝图（五大核心模块）

```mermaid
flowchart TD
  U["指针输入 (Titlebar / Tab / Card / Main / File / Capsule / Resizer)"] --> WIC["WindowInteractionController (统一指针锁定 + rAF 合批 + 护盾)"]
  WIC -->|"热路径: 零 React / 零回流"| V["视觉承载双轨"]
  WIC -->|"热路径: O(1) 内存命中"| SHI["SpatialHitIndex (Z序 BodyOccluder + 滚动增量更新 + DropZoneProvider)"]
  V --> V1["已有独立浮窗: 本体 GPU translate3d"]
  V --> V2["撕出 Tab / 卡片 / 主对话: LiveDragCarrier + 一次性 moveBefore 活体承接"]
  V --> V3["未创建文件 / 胶囊: 轻量命令式 Shell / CapsuleGhost"]
  SHI -->|"离散目标切换"| GHOST["DropGhostOverlay (独立半透明高亮框) / 卡片离散让位"]
  WIC -->|"冷路径: pointerup 一次提交"| COMMIT["WorkbenchWindows.transaction / DockStore.dispatch"]
  COMMIT --> PH["PanelHosts 双模内嵌宿主 (同文档 moveBefore + 瞬态中转层 + 跨文档 NativeFloat 回收)"]
  COMMIT --> SUB["四级切片订阅 (WeakMap asView -> bindWindows 过滤 -> DockProvider 解耦 -> useDockSelector)"]
  PH --> NATIVE["Electron 原生面协同 (NativeFloat 原生边框 + ManagedBrowser 静帧交接)"]
```

---

### 3.1 模块 A · 全场景活体保真的热冷分离交互内核（`apps/renderer/src/dock/interaction/`）

将分散在 `dock/gestures.ts`、`dock/windowDrag.ts`、`conversationWorkspace/drag.ts`、`files/fileDrag.ts` 与 `dock/pointerDrag.ts` 的指针手势统一收敛到一套热冷分离状态机。

#### A.1 指针锁定与内嵌表面护盾（`pointerDrag.ts` / `WindowInteractionController`）
- **指针捕获**：所有拖动（超过 6px 拖拽阈值后）与窗口/分隔条缩放（`pointerdown` 即刻）在触发元素上调用 `target.setPointerCapture(event.pointerId)`（捕获异常用 `try/catch` 兜底测试环境 jsdom），并绑定 `lostpointercapture` 与 `Escape` 作为兜底取消；**不再**将偶发 `window.blur` 等同于取消（除非窗口进入 `document.hidden` 或被系统强制中断）。
- **跨表面护盾**：拖动/缩放期间给 `document.body` 写入 `data-window-interacting="drag" | "resize"`（保留 `dock-dragging` / `dock-resizing` 兼容现有样式与测试，直至迁移完成）。通过 CSS 对 `iframe`、`.xterm`、`.cm-editor`、`webview` 统一施加 `pointer-events: none`，杜绝光标划过内嵌表面时吞事件断触。
- **视觉保真遵守（D5）**：`body[data-window-interacting]` **仅**控制 `user-select: none`、光标、`pointer-events` 护盾以及 `.cw-sidebar-slot` 等容器的 `transition: none`；**绝对不**对 L0/L1 机器关闭 `backdrop-filter` 或降级 `.dock-float` 阴影。

#### A.2 视觉承载双轨（严格满足 D1 + D7 活体视觉保真）
1. **已有独立浮窗（工具浮窗整组 / 对话浮窗）**：
   - 起手（`onStart`）将真实 `.dock-float` 提升至临时顶层 `z-index` 并附加临时 `will-change: transform`（仅交互期，严禁静态常驻）。
   - 热路径（`onMove → rAF`）仅执行一行 `frame.style.transform = \`translate3d(${dx}px, ${dy}px, 0)\``。
   - **P1a → P1b 阶段解耦桥**：在 P1b 完成浮窗 `moveBefore()` 内嵌前，对仍处于外置固定层的工具浮窗，在热路径同步对 `hosts.get(active).element` 施加同一句 `transform: translate3d(${dx}px, ${dy}px, 0)`（零布局读、零 `hosts.flush()`），落手同时清空；P1b 完成浮窗内嵌后拆除该过渡桥。
2. **撕出单个标签 / 单张卡片 / 主对话（已有活体 DOM，无独立浮窗外框）**：
   - 新建零 React 纯命令式 **`LiveDragCarrier`**（借鉴 `composer/capsuleGhost.ts` 的纯 DOM + WAAPI 思路，但**严禁**照抄 `capsuleGhost.ts` L72 在写 `transform` 后同步回读 `getBoundingClientRect()`）。
   - 起手（`onStart`，仅 1 次）：按光标在源标签/标题栏的相对横向比例计算自然还原抓点（彻底消除 `DockTabs` 缺 `floatingId` 导致的 `-160, -18` 左上瞬移），创建固定目标浮窗尺寸的 `LiveDragCarrier`（带完整窗口色调标题栏与正文容器 `.dock-carrier-body`），**通过 `PanelHosts.borrowToCarrier()` / `DocumentHosts.borrowToCarrier()` 用 `moveBefore()` 一次性把真实活体 DOM 原子移入 `.dock-carrier-body`**。
   - 热路径（`onMove → rAF`）：窗口尺寸全程固定不变（遵循 D1 不做吸附变形），每帧只写 `carrier.style.transform = \`translate3d(${dx}px, ${dy}px, 0)\``，零 React 提交、零 `flushSync`、零回流，同时 100% 展示活体终端/编辑器/对话/图表正文！
   - 落手或取消（`onDrop` / `onCancel`）：先将活体节点经 `moveBefore()` 交回瞬态中转层 → 提交一次性布局更新（`manager.transaction()` / `store.dispatch()`）→ 目标 `<DockSlot>` 在同次提交内 `moveBefore()` 原子接管 → 销毁 `LiveDragCarrier`。
   - **进入 Composer 胶囊门控态（D3）**：仅在进入/离开胶囊态的离散跳变点，将 `LiveDragCarrier` 用纯合成 WAAPI（`opacity` + `scale`，绝不轮询 `hosts.flush()`）平滑过渡到 `capsuleGhost`，离开时反向恢复。
3. **无活体 DOM 的拖出源（文件树未打开的文件、输入框胶囊、侧栏会话行）**：
   - 文件树拖出文件沿用轻量命令式 `FileDragShell`（图标 + 文件名 + 预览壳），胶囊继续复用 `capsuleGhost.ts`（并顺手移除其热路径多余的 `getBoundingClientRect()` 回读）。

#### A.3 带 Z 序遮挡与滚动失效的 `SpatialHitIndex` + 可插拔 `DropZoneProvider`
在 `onStart` 时一次性采样当前文档合法落点矩形并驻留内存，热路径每帧纯数值比对，**彻底清零 `document.elementsFromPoint()` 与 `getBoundingClientRect()`**：

1. **精密热区几何与门控**：
   - **画布外缘吸附带（`dock/snap.ts`）**：左右触发带 `24px`、顶边触发带 `20px`、四角 `72×72px`（1280×800 画布占比由 28.6% 降至 **7.3%**，降幅 74.4%）；保留 `16–20px` 退出滞回；增加**进入速度门控**（瞬时速度超过阈值，如 `> 1.4 px/ms` 快速甩过边缘时不误吸，减速逼近即吸）。
   - **右侧「工具轨 vs 窗口分屏」空间分区（D4）**：画布最右 `16px` 专属窗口右分屏吸附，工具轨卡片列表主体专属工具卡片停靠/排序；彻底废除 `WINDOW_EDGE_DWELL = 160` 与 0px 抖动重置。
   - **浮窗合并区（D2）**：仅收录目标可见浮窗的 34px `.dock-float-titlebar` / `.dock-tab-strip` 矩形，绝不收录浮窗正文。
   - **Composer 胶囊区（D3）**：仅收录 `ComposerDropTarget.editor`（真实文本编辑框矩形，不含底部工具栏按钮）；命中后需满足**停留 ≥ 110ms 或持续低速（`< 0.25 px/ms` 保持 ≥ 80ms）**才激活胶囊态。
2. **Z 序防穿透遮挡（Top-to-Bottom Painter's Algorithm）**：
   - 读取 `WindowFocusStore.getSnapshot().order` 构建自顶向下的命中栈（跳过被拖窗口自身）：
     1. 优先级 1：画布最外沿吸附带（`24px` 左 / `16px` 最右 / `20px` 顶 / `72×72px` 四角，按住 `Ctrl/Cmd` 跳过）；
     2. 优先级 2：自顶向下逐一遍历可见浮窗：先判其 34px 标题栏/标签条合并区；若未中标题栏但坐标落在该浮窗的**整窗正文矩形（`BodyOccluder`）**内，**立刻终止向下检测（`blocked = true`）**，防止穿透上层浮窗正文点中下层浮窗标题栏或背后的停靠区/他人的对话工具区（保持 `dock/ownership.test.tsx` 契约）；
     3. 优先级 3：左右底共享停靠区与工具轨主体；
     4. 优先级 4：带速度/停留门控的 Composer 文本区（若未被更高层浮窗遮挡）；
     5. 扩展预留：所有落点检测均实现统一接口 `DropZoneProvider { id, priority, collect(ctx), hitTest(point, velocity, dwellMs, occluders) }`，使后续规划的「对话画板（Context Board）」`boardDropAt` 可零侵入插拔接入。
3. **边缘自动滚动与缓存增量失效**：
   - 边缘自动滚动直接对 `SpatialHitIndex` 内已缓存且经过 Z 序遮挡裁剪的可滚动容器矩形（`.dock-card-list`、`.dock-tabs`、`.cw-snap-viewport`）做边缘 `28px` 数学判定，移除 `gestures.ts` 末尾的二次 `elementsFromPoint()`。
   - 为上述容器挂临时 `{ passive: true }` `scroll` 监听，滚动产生 `deltaX / deltaY` 时仅对该容器内子项矩形执行 $O(k)$ 增量偏移修正（`rect.y -= deltaY`），监听 `window.resize` 时标记全索引脏并懒重建。

#### A.4 独立半透明幽灵预览（`DropGhostOverlay`）与卡片离散让位
- 仅在 `activeTargetKey` 发生离散切换时更新一个挂载于 `document.body` 的纯命令式 **`DropGhostOverlay`**（半透明主题色圆角高亮框，严格遵守 `styles/tokens.css` 动效 token 与 `motionReduced()`，不涉及任何 React 渲染，不改动任何邻居窗口样式）。
- 当卡片在 `left` / `rail` 列表内拖拽排序时，由 `SpatialHitIndex` 算出离散的 `(region, insertIndex)`，**仅在索引跳变时**通过纯 CSS `transform: translateY(±gap)` 让兄弟卡片平滑让位，彻底告别每帧 `dockReducer` 深拷贝与 `useCardReorder` 的 `hosts.flush()` 轮询。

---

### 3.2 模块 B · 全区域 `moveBefore()` 双模内嵌宿主（`apps/renderer/src/dock/hosts.ts`）

将 `PanelHosts` 演进为「同文档默认 `moveBefore()` 原子内嵌 + 跨文档/旧浏览器外置回退」的双模架构，分三步（**浮窗 → 右/底栏 → 左栏**）渐进扩面，彻底解决外置 `position: fixed` 追帧拖尾与多份全树 `MutationObserver` 扇出。

1. **内嵌条件扩面**：
   - 只要槽位与宿主在同一 `Document` 且宿主连接态支持 `Element.prototype.moveBefore`，所有区域（`float` / `right` / `bottom` / `left` / `rail`）一律原子内嵌到 `<DockSlot>` 中并标记 `data-dock-embedded`。
   - 精简 `PanelHosts.measure()`：内嵌态宿主跳过祖先裁剪遍历、`clip-path` 计算与手工 `left/top/width/height/z-index` 回写，仅保留 `dataset.dockRegion` / `data-dock-maximized` 元数据与 `ResizeObserver` 驱动的 `PanelVisibility` 通知；当所有区域均已内嵌时，移除 `hosts.ts` 与 `DockFloatingLayer` 挂在 `document.body` 上的冗余全树 `MutationObserver`。
2. **两级停靠与「同帧无损中转层」**：
   - **隐藏停车层（`.dock-parking-layer`，`hidden` + `inert`）**：承载真正不可见的后台 Tab、折叠卡片与最小化面板，确保离屏零布局开销。将现有仅限 Rail 的 `rememberScroll(id)`（`hosts.ts` L143/L173）扩展至**所有区域**的槽位卸载前，恢复显示时沿用 `pendingScroll`（`WeakRef` 偏移表）精确还原滚动条。
   - **同帧瞬态中转层（`.dock-handoff-layer`）**：解决同一 React commit 内槽位迁移（如切换 `DockFullscreen`、拖放落位换槽、`LiveDragCarrier` 交接）因先卸载旧槽、后挂载新槽而短暂落入 `display: none` 导致焦点/滚动条/iframe 状态闪烁的问题：
     - 样式设为 `position: fixed; left: 0; top: 0; width: 0; height: 0; overflow: hidden; visibility: hidden; pointer-events: none`（**严禁** `inset: 0`，避免中转期被误测为全屏尺寸），移入中转层时临时锁定宿主原像素宽高 `width/height`；
     - 旧 `<DockSlot>` `useLayoutEffect` 清理时，先 `moveBefore()` 至 `.dock-handoff-layer` 并入队一个 `queueMicrotask`；
     - 同一次提交中，新 `<DockSlot>` `useLayoutEffect` 挂载时直接从 `.dock-handoff-layer` 用 `moveBefore()` 接走并移除临时宽高（全程不进 `display: none`，滚动、焦点、iframe、WebGL/Canvas 零中断）；
     - 若微任务执行时仍无人认领（说明面板确实被隐藏），才执行 `rememberScroll(id)` 并移入 `hidden` 的 `.dock-parking-layer`。
3. **5 处壳层耦合精确处理**：
   - **`DockModalFocus` 双重修复（[DockRegions.tsx](https://github.com/the-snowpear/omp-studio/blob/e001c9c7d117e6b08713ca8025a6d1eb4ba77b03/apps/renderer/src/dock/DockRegions.tsx#L979-L995)）**：
     - 修复 L979：`frame()` 优先 `host.closest<HTMLElement>("[data-dock-modal]")`，查不到再回退 `doc.querySelector<HTMLElement>(\`[data-dock-modal][aria-owns="${host.id}"]\`)`；
     - 修复 L992：当 `frame()?.contains(host)` 为真时，`roots` 仅取 `[frame()]` 避免每个可聚焦控件被收集两遍，且此时 `WindowFrame` 不再写冗余 `aria-owns`。
   - **Chromium 嵌套滚动丢步**：将 `hosts.attachRailScroll()` 泛化为 `attachEmbeddedScroll()`，同时挂载到 `region === "rail"` 与 `region === "left"` 的 `.dock-card-list`。
   - **`SidebarDockCards.tsx` 与 `AppSidebar.tsx`**：[SidebarDockCards.tsx](https://github.com/the-snowpear/omp-studio/blob/e001c9c7d117e6b08713ca8025a6d1eb4ba77b03/apps/renderer/src/sidebar/SidebarDockCards.tsx#L29) / [L83](https://github.com/the-snowpear/omp-studio/blob/e001c9c7d117e6b08713ca8025a6d1eb4ba77b03/apps/renderer/src/sidebar/SidebarDockCards.tsx#L83) 已天然兼容内嵌；左栏内嵌完成后，[AppSidebar.tsx](https://github.com/the-snowpear/omp-studio/blob/e001c9c7d117e6b08713ca8025a6d1eb4ba77b03/apps/renderer/src/sidebar/AppSidebar.tsx#L195-L208) 底栏动画轮询可移除 `dockHosts?.flush()`，仅保留 `pinDrawer()`。
   - **跨文档 `NativeFloat` 内嵌与完整回收**：保留 `host.element.ownerDocument === doc` 守卫（跨文档走 `append()`）；面板进入子窗后直接内嵌于子窗 `<DockSlot>`，并为子窗维护轻量 `.dock-parking-layer` 承载子窗多标签浮窗的隐藏标签；在子窗关闭/收回主窗（`dispose()`）时，务必将子窗槽位与子窗停车层中的全部宿主完整迁回主文档，避免随子窗销毁丢实例。
   - **Containing Block 铁律**：静态浮窗（`.dock-float`）**绝不**常驻 `transform`、`will-change: transform` 或 `contain: paint/layout/strict`（避免破坏 [AppSelect.tsx](https://github.com/the-snowpear/omp-studio/blob/e001c9c7d117e6b08713ca8025a6d1eb4ba77b03/apps/renderer/src/AppSelect.tsx#L116-L131) 与 CodeMirror Tooltip 的 `position: fixed` 包含块）；仅在活跃拖动帧动态设置 `transform` / `will-change`，落手/取消同步清空。

---

### 3.3 模块 C · 零视觉妥协的性能护栏与缩放链路（严格贯彻 D5）

本模块明确承诺：**不以牺牲任何用户可见视觉质量（阴影、壁纸毛玻璃、缩放期内容实时重排）换取帧率**；仅消除用户无感知的浪费与人机对抗延迟。

1. **消除人机对抗延迟与高频样式抖动**：
   - `App.css` / `workspace.css`：在 `body.is-resizing` 下显式增加 `.cw-sidebar-slot { transition: none; }`（消除拖拽左栏调宽时与 120ms 宽度缓动对抗的橡皮筋发粘感）。
   - `AppSidebar.tsx`（`onResizePointerDown` / `onSplitPointerDown`）与 `useWorkbenchResizers.ts`（`onPanelResizePointerDown` / `onBottomResizePointerDown`）：用 `requestAnimationFrame` 合批高频 `pointermove` 样式写入，落手时取消挂起帧并立刻写入最终值，避免高回报率鼠标在单帧内重复触发样式失效。
   - 浮窗缩放热区加宽（`dock/dock.css` & `dock/snap.ts`）：保持既有外探策略，将 8 方向缩放边由 6px（外探 3px）放宽至 **10px（外探 6px / 内占 4px）**，四角由 12×12px 放宽至 **16×16px**，吸附共享分界线 `.cw-snap-divider` 命中带同样增至 10px（视觉线仍保持精致 1–2px）。
2. **无感消除重型面板冗余开销（保持实时重排）**：
   - **纯平移零重排**：得益于模块 A + B，拖动浮窗与 `LiveDragCarrier` 全程不改变面板宽高，因此 `TerminalPane`、`FileTextEditor`、`ConversationVirtualList` 与 `@container conversation-window` 在拖动期自然 0 次触发。
   - **`TerminalPane.tsx` 缩放期零视觉妥协优化**：保留每帧 rAF 对齐的 `host.fit?.fit()` 实时终端排版，但记录 `lastSize = { cols, rows }`，**仅当 `cols` 或 `rows` 实际变化时**才下发 `api.resize` IPC（并对连续变化的 PTY `api.resize` IPC 做轻度 ~32ms 尾合并，本地画布仍逐帧贴合无裁剪、无延迟）。
   - **软件合成与低配分级**：维持既有 [apps/desktop/src/perf-profile.ts](https://github.com/the-snowpear/omp-studio/blob/e001c9c7d117e6b08713ca8025a6d1eb4ba77b03/apps/desktop/src/perf-profile.ts) + [apps/renderer/src/perf/tiers.css](https://github.com/the-snowpear/omp-studio/blob/e001c9c7d117e6b08713ca8025a6d1eb4ba77b03/apps/renderer/src/perf/tiers.css) 的 `L0–L3` 机器分级机制，绝不在 L0/L1 硬件加速机上擅自关模糊或关阴影。
3. **严格对齐仓库动效门禁（[scripts/check-renderer-motion.mjs](https://github.com/the-snowpear/omp-studio/blob/e001c9c7d117e6b08713ca8025a6d1eb4ba77b03/scripts/check-renderer-motion.mjs)）**：
   - 组件 CSS 禁止字面时长（`120ms` 等）、裸 `ease*`/`cubic-bezier()`、`transition: all` 与组件内 `prefers-reduced-motion`；允许 `transition: none`。
   - 所有新增过渡与 WAAPI 动画必须引用 `styles/tokens.css` 与 `src/motion.ts` 的 `MOTION_MS` / `MOTION_EASE`，且执行前必检 `motionReduced()`，用 WAAPI `onfinish`/`oncancel` 收尾而非依赖 `transitionend`。

---

### 3.4 模块 D · 高优先级 Electron 原生面升级（P1c，严格贯彻 D6 + D7）

#### D.1 独立弹出系统窗口（`NativeFloat`）三平台原生化与 IPC 瘦身
1. **彻底消除 32ms IPC 回写风暴（P0 先行）**：
   - 在 [apps/desktop/src/floating-windows.ts](https://github.com/the-snowpear/omp-studio/blob/e001c9c7d117e6b08713ca8025a6d1eb4ba77b03/apps/desktop/src/floating-windows.ts#L98-L111) 中，将 32ms 节流改为 **250ms 尾防抖**（每次 `move` / `resize` 重置计时器，拖动期间零 IPC 回写主窗 Store），并在 `process.platform === "win32"` 时额外监听 `moved` / `resized` 提前立即 flush（注意：Linux 不支持 `moved`/`resized`，macOS 上 `moved` 是 `move` 别名故不可提前 flush）。
   - 在 `publish()` 中增加 `lastPublished`（`rect` + `minimized` + `maximized` + `visible`）相等去重，屏蔽 Windows 小数 DPI 缩放下移动窗口偶发的 ±1px 虚假 `resize` 抖动。`minimize` / `maximize` / `unmaximize` / `restore` / `show` / `hide` / `close` 仍立即同步。
   - 在 [apps/renderer/src/dock/NativeFloat.tsx](https://github.com/the-snowpear/omp-studio/blob/e001c9c7d117e6b08713ca8025a6d1eb4ba77b03/apps/renderer/src/dock/NativeFloat.tsx#L112-L117) 对子窗 `view.addEventListener("resize", ...)` 补齐 rAF 合并。
2. **三平台原生边框与 Win11 DWM / Snap Layouts 升级（P1c 高优）**：
   - **主进程创建配置**：在 `apps/desktop/src/platform/window-chrome.ts` 抽象独立浮窗专用的 `floatWindowChromeOptions(platform, theme, env)`：
     - **Windows (`win32`)**：启用 `titleBarStyle: "hidden"` + `titleBarOverlay: { color, symbolColor, height: TITLEBAR_OVERLAY_HEIGHT }`（自动恢复 Win11 系统圆角、DWM 阴影与完整原生 Snap Layouts / 拖拽贴边吸附）。
     - **macOS (`darwin`)**：启用 `titleBarStyle: "hiddenInset"` + `trafficLightPosition`（复用 `TRAFFIC_LIGHT_POSITION`，恢复原生红绿灯与系统窗口阴影）。
     - **Linux (`linux`)**：按会话类型（X11 vs Wayland，`XDG_SESSION_TYPE` / `WAYLAND_DISPLAY`）自动探测——在无稳定服务端装饰/易丢失按钮的 Wayland 环境下优雅回退为 `frame: false` 自定义轻量三键（且不调用无效的 `alwaysOnTop` 报错）；在支持的 X11 桌面按能力启用。
   - **显式契约通告**：扩展 [apps/desktop/src/floating-windows-shared.ts](https://github.com/the-snowpear/omp-studio/blob/e001c9c7d117e6b08713ca8025a6d1eb4ba77b03/apps/desktop/src/floating-windows-shared.ts) 的 `FloatWindowTicket`，新增 `chrome: "native-hidden" | "frameless"` 字段，渲染层零猜测：
     - 当 `chrome === "native-hidden"` 时，`WindowFrame` 在原生子窗中自动隐藏自绘最小化/最大化/关闭三键；`.dock-native-float > .dock-float-titlebar` 高度对齐 `env(titlebar-area-height, 36px)`，标题栏空白区声明 `-webkit-app-region: drag`，按钮/标签/Pin 菜单声明 `-webkit-app-region: no-drag`；Windows 右侧按 `calc(100% - env(titlebar-area-x, 0px) - env(titlebar-area-width, 100%))` 留出系统三键安全区，macOS 左侧为红绿灯留出安全内边距。
     - 当 `chrome === "frameless"`（如 Linux Wayland 回退）时，保留现有自绘控制按钮与拖窗行为。
   - **主题与背景实时同步**：更新 [apps/desktop/src/main.ts](https://github.com/the-snowpear/omp-studio/blob/e001c9c7d117e6b08713ca8025a6d1eb4ba77b03/apps/desktop/src/main.ts#L917) 的 `registerTitleBarOverlayIpc({ hasTitleBarOverlay })`，放行带原生 chrome 的浮动窗口 `WebContents`；当主窗切换深浅主题或壁纸着色时，主进程广播或同步调用 `applyTitleBarOverlay()` 刷新所有活跃原生浮窗的标题栏配色与背景色。

#### D.2 内置托管浏览器（`ManagedBrowserPane`）网页静帧平滑交接（P1c 高优）
由于 Electron `WebContentsView` 是叠加在渲染器之上的原生跨进程视图，在高频拖动时异步 `setBounds` 必然落后于 DOM 动画帧。为落实 D7（拖动时看到网页画面而不退回图标占位卡）：
1. **协议与 IPC 扩展**（严格遵循 `AGENTS.md`：只增最小必需接口，不做冗余校验器）：
   - [packages/studio-protocol/src/contracts/managed-browser.ts](https://github.com/the-snowpear/omp-studio/blob/e001c9c7d117e6b08713ca8025a6d1eb4ba77b03/packages/studio-protocol/src/contracts/managed-browser.ts)：在 `ManagedBrowserApi` 新增可选方法 `snapshot?(input: { sessionId: string; pageId: string }): Promise<string | null>`（返回轻量 JPEG Data URL 或 `null`）。
   - [apps/desktop/src/managed-browser.ts](https://github.com/the-snowpear/omp-studio/blob/e001c9c7d117e6b08713ca8025a6d1eb4ba77b03/apps/desktop/src/managed-browser.ts) & [apps/desktop/src/managed-browser-ipc.ts](https://github.com/the-snowpear/omp-studio/blob/e001c9c7d117e6b08713ca8025a6d1eb4ba77b03/apps/desktop/src/managed-browser-ipc.ts) & [apps/desktop/src/chrome-api.ts](https://github.com/the-snowpear/omp-studio/blob/e001c9c7d117e6b08713ca8025a6d1eb4ba77b03/apps/desktop/src/chrome-api.ts)：
     - **严禁**调用现有的 `DesktopManagedBrowser.capture()`（其内部使用 `contents.debugger.attach("1.3")` 走 CDP，会与 DevTools/Agent 调试冲突且极慢）；
     - 改用原生轻量的 **`live.view.webContents.capturePage()`** + 缩放到视口逻辑尺寸 + `image.toJPEG(72)`，每活页在主进程维护**至多 1 张**有界缓存（在 `did-stop-loading` / 页面切入隐藏前 / 空闲节流时机低频刷新，页面关闭或释放时立即清除）；
     - 渲染层调用 `snapshot()` 时优先秒回缓存帧，若无缓存再触发一次异步 `capturePage()` 补回（绝不阻塞拖拽起手第一帧）。
2. **渲染层无闪烁交接（`ManagedBrowserPane.tsx` + `useBrowserPresentation.ts`）**：
   - `useBrowserPresentation` 感知 `body[data-window-interacting="drag"]`（以及 `LiveDragCarrier` 借用态）：起手时立刻把最新静帧 `<img className="mb-drag-snapshot">` 铺满 `.mb-viewport`（若尚未有缓存帧则临时展示 `Placeholder` 并异步无缝淡入静帧），同步下发一次 `visible: false` 停放原生 `WebContentsView`；
   - 拖动期间 `WebContentsView` 零 IPC 洪峰、零拖影，窗口内清晰保留网页实时截图随 GPU `translate3d` 满帧移动；
   - 落手（`pointerup`）后下发一次 `api.present({ visible: true, bounds, clip })`，待 `present` Promise resolve 后下一帧移除静帧遮罩，实现零闪烁无缝复原；
   - 缩放（`data-window-interacting="resize"`）期间对 `api.present` 保持 rAF 合并（保持实时网页可见与跟手缩放）。

---

### 3.5 模块 E · 四级状态订阅断链与写时复制（P2）

按自上而下的依赖顺序逐层断链，否则底层优化会被上层全量通知击穿：

1. **第一级（`conversationWorkspace/store.ts` + `Workspace.tsx`）**：
   - 用 `WeakMap<WorkbenchWindow, ConversationView>` 缓存 `asView(record)`，未变更的窗口严格保持对象引用不变；
   - 将 `WorkspaceContents` 拆细订阅：`ConversationDocumentBody` 的 `context` 使用 `useMemo` 稳定引用，避免无关窗口移动击穿 `shellBridge.ts` L55 `sameRegion()` 导致共享 `Titlebar` / `AppSidebar` 重渲染；各 `ConversationWindow` 按 `viewId` 独立订阅。
2. **第二级（`dock/store.ts` + `dock/model.ts`）**：
   - `DockStore.bindWindows()` 订阅全局 `WorkbenchWindows` 时按 `this.documentId` 做归属与差异过滤，非本对话窗口变化绝不调用 `this.publish(false)`；
   - 将 `dock/model.ts` 的 `dockReducer()` 从入口全量 `copy(layout)` + 出口 `JSON.stringify` (`same()`) 改造为**按分支写时复制（Copy-on-Write）**，未触及的 `agentPanels`、`browserPages`、`fileViews`、`diagramViews`、`cards`、`hidden` 严格保持原引用；清理 `dock/windows.ts` L38 与 `dock/store.ts` 热路径上的 `JSON.stringify` 比对。
3. **第三级（`dock/DockContext.tsx` 的 `DockProvider`）**：
   - 解除 `DockProvider` 顶层对整个 `engine.store` 快照的 `useSyncExternalStore` 订阅与每帧 `JSON.stringify` `dynamicKey`；改为独立订阅动态面板注册集合的引用变化（受益于第二级 CoW），使普通浮窗移动、尺寸调整、焦点切换完全不触发 `DockProvider` 重渲染。
4. **第四级（`useDockSelector` 终端消费者）**：
   - 在 `DockContext.tsx` 导出 `useDockSelector(selector, isEqual = Object.is)`（与已有 `useDockEngine()` 配合）；
   - 将 [AppShell.tsx](https://github.com/the-snowpear/omp-studio/blob/e001c9c7d117e6b08713ca8025a6d1eb4ba77b03/apps/renderer/src/workbench/AppShell.tsx#L239)（4,235 行）以及 `ToolWindowTabs`、`DockCard`、`DockGroupRegion` 等高频受波及组件从全量 `useDock()` 迁移至细粒度 `useDockSelector()`。

---

## 4. 分阶段实施路线图与工期估算

建议在同一工作树内按以下里程碑分步提交，每步保持构建与测试绿灯、随时可按提交独立回退：

| 阶段 | 参考工期 | 核心交付内容 | 阶段边界与回滚点 |
|---|---|---|---|
| **P0 · 止血、高 ROI 手感与 LoAF 基线** | **1–2 人日** | 1. 在 `workbench-perf-entry.tsx` 新增 3 秒多浮窗自由拖动与吸附穿越 LoAF 基准；<br>2. 修 `dock/gestures.ts` 自由浮窗 `projectionKey`（剥离动态 `rect`）并给 `conversationWorkspace/drag.ts` 补 Dock 悬停缓存键；<br>3. 为 `pointerDrag.ts` 与 `beginDockResize` 补 `setPointerCapture` 与拖动期 `iframe`/`.xterm`/`.cm-editor` 指针护盾（取消 `window.blur` 直接 cancel）；<br>4. 浮窗合并热区收敛至 34px 标题栏/标签条，`DockTabs` 透传 `floatingId` 消除起手瞬移；<br>5. 调整 `snap.ts` 边缘热区（24px/20px/72px）+ 速度门控、缩放热区加宽至 10px/16px、Composer 文本区 110ms/低速门控、右侧 16px 分屏与工具轨水平分区（移除 0px 静止重置）；<br>6. `AppSidebar` / `useWorkbenchResizers` 补 rAF 合批，`body.is-resizing` 下关闭 `.cw-sidebar-slot` 120ms 过渡；<br>7. `TerminalPane.tsx` 补 `cols/rows` 相等跳过 `api.resize` IPC；<br>8. `floating-windows.ts` 改为 250ms 尾防抖 + bounds 去重 + `win32` `moved`/`resized` 立即提交（兼容 Linux），`NativeFloat.tsx` `resize` 补 rAF 合并。 | 不改布局持久化结构、不改宿主拓扑、不改协议；可单 PR 整体回退 |
| **P1a · 热冷分离交互内核 + 活体 `LiveDragCarrier` + 幽灵预览** | **5–7 人日** | 1. 落地统一 `WindowInteractionController` 与可插拔 `DropZoneProvider`；<br>2. 已有独立浮窗本体 GPU `translate3d`（工具浮窗未内嵌前启用「外框+外置宿主双节点同步 `translate3d`」过渡桥）；<br>3. 落地零 React 命令式 **`LiveDragCarrier`**，撕出单 Tab / 单卡 / 主对话时起手一次 `moveBefore()` 承接完整活体正文、热路径纯 `translate3d`、松手归位（绝不在热路径回读 rect）；<br>4. 落地带 Z 序 `BodyOccluder` 与容器 `scroll` 增量失效的 `SpatialHitIndex`，彻底清零热路径 `elementsFromPoint()` / `flushSync`；<br>5. 落地独立半透明 `DropGhostOverlay`，废除 `previewWindowLayout()` 改写邻居与 WAAPI `hosts.flush()` 轮询，左/轨卡片排序改为离散索引 `translateY` 让位；<br>6. 严守 D5：绝不降级阴影、玻璃模糊或缩放期内容重排。 | 完整替换拖拽热路径但保留 `PanelHosts` 现有外置层兼容；老测试按新交互语义同步更新 |
| **P1b · `moveBefore()` 全区域渐进内嵌与宿主统一** | **4–6 人日** | 按 **浮窗 → 右/底栏 → 左栏** 三步渐进扩面（建议拆成 3 个独立小提交）：<br>1. **浮窗内嵌**：`PanelHosts` 启用浮窗 `moveBefore()` 内嵌 + 瞬态 `.dock-handoff-layer` + 全区域 `rememberScroll`；修复 `DockModalFocus` L979/L992 焦点与 `aria-owns`；拆除 P1a 双节点同步过渡桥；子窗 `NativeFloat` 内嵌宿主 + 子窗停车层完整回收；<br>2. **右/底栏内嵌**：验证 `DockFullscreen` 无损交接、多 Tab 切换滚动保活、终端/CodeMirror/iframe 状态零丢失；<br>3. **左栏内嵌**：将 `attachRailScroll` 扩面至左栏卡片列表，清理 `AppSidebar` 底栏动画轮询的 `dockHosts?.flush()`，移除冗余 `document.body` 全树 `MutationObserver`。 | 每扩一个区域单独跑 `hosts.test.ts` + 保活回归，出问题可单区域回退 |
| **P1c · 高优原生体验：`NativeFloat` 三平台原生化 + `ManagedBrowser` 静帧拖拽** | **3–5 人日** | 1. **独立窗原生化（D6）**：`window-chrome.ts` 抽象 `floatWindowChromeOptions()`（Win11 `titleBarStyle: "hidden"` + `titleBarOverlay`、macOS `hiddenInset` + 红绿灯、Linux X11/Wayland 探测降级）；`FloatWindowTicket` 增加 `chrome` 字段；`main.ts` `hasTitleBarOverlay` 放行原生浮窗变色；`WindowFrame` 按 `chrome` 显隐自绘三键并适配安全区内边距与 `-webkit-app-region`；<br>2. **网页静帧交接（D7）**：扩展 `studio-protocol` `ManagedBrowserApi.snapshot?` + `managed-browser.ts` 轻量 `capturePage()` JPEG 预缓存（绝不用 `debugger.attach`）+ `ManagedBrowserPane` 拖动期零阻塞静帧展示与落手无缝复原。 | 本阶段唯一涉及 `studio-protocol` 与主进程原生铬改动，须在三平台真机与 `npm run test:tooling` 下闭环验收 |
| **P2 · 四级状态订阅解耦与画板扩展口** | **4–6 人日** | 1. `conversationWorkspace/store.ts` `asView` `WeakMap` 缓存 + `WorkspaceContents` 切片与 `context` `useMemo`；<br>2. `DockStore.bindWindows()` 按 `documentId` 过滤 + `dockReducer` 按分支 CoW + 清理热路径 `JSON.stringify`；<br>3. 拆离 `DockProvider` 顶层整快照订阅与 `dynamicKey`；<br>4. 新增 `useDockSelector()` 并迁移 `AppShell.tsx` 及核心 Dock 壳组件；<br>5. 梳理稳定 `DropZoneProvider` 扩展契约文档，为「对话画板」接入 `boardDropAt` 铺路。 | 纯内部性能与可维护性重构，对外交互行为零变化 |

---

## 5. 量化性能基线与验收门禁

### 5.1 自动化 LoAF 性能基准（`apps/renderer/src/workbench-perf-entry.tsx`）
在 P0 开始前于 `ompWorkbenchPerf` 暴露窗口拖拽基准方法（利用 Chromium 原生 `PerformanceObserver({ type: "long-animation-frame" })`）：
1. **场景 A · 多浮窗连续自由拖动 3 秒**（并发 3 张浮窗，含活跃流式对话 + 终端 + 代码编辑器）：
   - 帧间隔 P95：60Hz `< 16.6ms`（高刷屏目标 `< 8.3ms`）；
   - Long Animation Frames（LoAF）次数：`0`；
   - `entry.scripts[].forcedStyleAndLayoutDuration`：P1a 后趋近 `0ms`；
   - 拖动热路径 React Commit 次数：P1a 后收敛为首尾各 `1` 次（移动中为 `0`）。
2. **场景 B · 穿越热区与分界线拖拽回归**：
   - 拖浮窗快速划过另一浮窗正文 → 零误合并；
   - 拖对话窗快速掠过底部 Composer 工具栏与编辑框 → 零误坍缩；
   - 拖进吸附边 → 邻居窗口在 `pointerup` 前零 DOM 几何变动；
   - 拖动侧栏调宽 → `.cw-sidebar-slot` 无过渡滞后，`TerminalPane` 在 `cols/rows` 未变时 `api.resize` 调用次数为 `0`。

### 5.2 命令门禁（遵循 `AGENTS.md`，优先经 `.tools/build-cache/run.cjs` 执行）
- 每个阶段必跑：
  - `node .tools/build-cache/run.cjs npm run check -- --fast`（覆盖架构约束 `arch`、选择器规则 `selects`、动效规则 `motion`、增量类型检查 `types`）
  - 渲染层改动跑：`node .tools/build-cache/run.cjs npm run check -- --only renderer`，并补跑定向测试（`dock/hosts.test.ts`、`dock/lifetime.test.tsx`、`dock/ownership.test.tsx`、`dock/railBehavior.test.tsx`、`dock/scrollChain.test.ts`、`conversationWorkspace/drag.test.ts`、`conversationWorkspace/Workspace.integration.test.tsx`）
  - 桌面层改动（P0 / P1c）跑：`node .tools/build-cache/run.cjs npm run check -- --only desktop`（覆盖 `apps/desktop/test/floating-windows.test.ts`）
  - 涉及 `studio-protocol` 或原生窗能力（P1c）补跑：`node .tools/build-cache/run.cjs npm run check -- --production` 与 `node .tools/build-cache/run.cjs npm run test:tooling`

### 5.3 三平台真实安装包验收矩阵（非仅 Vite Web 预览）
- **Windows 11**：100% / 125% / 150% DPI 缩放；开启 `data-backdrop="on"` 壁纸毛玻璃与光效（验证 D5 视觉无闪烁/无降级）；验证独立弹出窗原生圆角、阴影、Win11 Snap Layouts 与主题切换变色（D6）。
- **macOS Apple Silicon**：Command 暂停吸附、触控板拖拽与手势平滑度、独立弹出窗原生红绿灯位置与标题栏安全区避让。
- **Linux x64（X11 & Wayland）**：验证独立弹出窗 250ms 防抖同步（不依赖 `moved`/`resized`）、Wayland 优雅降级为自绘三键无报错、X11 正常行为。
- **跨区域/跨窗活体保活**：在 1920 / 1440 / 1280 / 800px 视口下，逐项验证终端 scrollback、CodeMirror 撤销栈与光标、GraphicPreview iframe、对话虚拟列表阅读锚点、以及内置网页静帧交接与复原（D7）。
- **双语与预览模式**：任何新增/修改的用户可见提示文案（如拖放提示、按钮 ARIA、tooltip）同一次提交提供中英文，并在预览开/关与 `zh → en → zh` 切换下验证。

---

## 6. 硬性工程约束与禁止事项

1. **严守视觉保真（D5）**：不得为了跑高帧率在 L0/L1 机器上关闭 `backdrop-filter`、降级浮窗阴影，或冻结/裁剪缩放中的终端/编辑器/对话重排。
2. **严守架构边界（`scripts/architecture.test.mjs`）**：`apps/renderer` 不得导入 `electron` 或 Node 内置模块；不引入第三方停靠库；不编写结果/事件校验器（`validate*Result` / `validate*Event`）；不为内部校验器或畸形输入编写套娃测试。
3. **严守动效规则（`scripts/check-renderer-motion.mjs`）**：所有非零时长与曲线必须使用 `styles/tokens.css` 与 `src/motion.ts` token；`transition: all` 与组件内 `prefers-reduced-motion` 均会被门禁拦截。
4. **严守预览与真实隔离**：不把 mock 写入 Host/Store/Reducer；预览开关下的演示数据与真实路径互不污染。
5. **严守安全与状态边界**：绝不调用 `DesktopManagedBrowser.capture()`（CDP `debugger.attach`）做拖拽截图；绝不在静态 `.dock-float` 上常驻 `transform` / `will-change` / `contain: paint|layout|strict`。
