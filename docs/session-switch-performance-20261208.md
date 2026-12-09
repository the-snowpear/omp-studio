# 对话切换性能升级记录

基线提交：`0b719490`。开发分支：`codex/session-switch-performance`。
阶段顺序固定为 P0 → P1a → P1b → P2；当前阶段的定向验证、交叉审查与生产门禁完成后才进入下一阶段。

## 环境与验证范围

- 在独立工作树实施，原工作区的 `todo.txt` 未作修改。Git 阶段提交作为恢复点。
- 新工作树的依赖与 `tmp/` 通过本机 junction 放到 D 盘；构建与测试使用 `.tools/build-cache/run.cjs`。
- vendor 固定为仓库声明的上游提交，使用既有 overlay/接缝补丁准备开发环境，没有修改 Runtime 实现或扩大驻留池。
- 工作树自身无法解析 `playwright-core`。P1b 期间找到本机已有的 1.62.1，通过 `PLAYWRIGHT_MODULE` 传给原生脚本；Electron 43.8.8 与当前锁定的版本一致。原生测试使用独立 profile 和合成归档。
- 不升级 React，不引入 Activity 池；可选 P2b 需要原生剖析证据与用户批准。

## P0：精确失效与首帧减负

Worker-A 修改：

- `conversationWorkspace/{client,projectReads,drag}.ts`：目标会话失效、辅助读取补齐、回执归属、拖拽阈值后测量。
- `dock/windowDrag.ts`：复用原有手势阈值，支持惰性几何测量。
- `conversation/conversationStore.ts`、`valueBytes.ts`：共享无序列化的显示数据字节估算。
- `packages/host-client-api/src/facade.ts`：bootstrap 的能力、命令清单和居民读取并行。
- `packages/studio-host/src/session-archive-reader.ts`：安全字节上界估算超过 75% 时回退精确序列化；复用前通过 lstat 检查归档身份及版本。
- 对应 `client`、`projectReads`、`drag`、`shared-reads` 和 `session-archive-reader` 行为回归。

Worker-B 修改（下列路径相对 `apps/renderer/src/`）：

- `settings/typography.ts`：七个 CSS 变量没有变化时不重复写入。
- `conversationWorkspace/{shellBridge,PersistentWorkbenchShell}`、`workbench/AppShell.tsx`：标题、导航、侧栏、背景独立发布和订阅，事件回调读取最新提交状态。
- `conversation/{ConversationPane,ConvoTranscript,ConversationVirtualList,rowHeightCache}`：按会话和视图保存最多 128 份最近测量上下文，首帧 overscan 2、绘后恢复 6，未测量尾部限制为 8 行。
- `conversation/ConversationMinimap.tsx`：首次测量延后到 RAF。
- `highlight/{pool,HighlightedCode}`：首帧同步命中已有高亮结果。
- 对应字体、壳订阅/回调、行高、HighlightPool 和 Markdown 高亮回归。

交叉审查由两名代理分别检查另一侧 diff，重点检查回执时序、归档安全边界、缓存身份、最新回调和资源释放。审查发现的跨会话行高上下文问题已修复，回执先于 ACK 的竞态已补回归。

验证命令（均在新工作树运行）：

```text
node .tools/build-cache/run.cjs node scripts/check.mjs --only studio-host
node .tools/build-cache/run.cjs node scripts/check.mjs --only host-client-api
node .tools/build-cache/run.cjs node scripts/check.mjs --only renderer
node .tools/build-cache/run.cjs node scripts/check.mjs --only renderer --suite conversationWorkspace --suite FontSettings --suite highlight --suite rowHeightCache --suite ConversationMinimap --suite ConversationVirtualList
node .tools/build-cache/run.cjs node scripts/check.mjs --only renderer --suite ConversationMinimap
node .tools/build-cache/run.cjs node scripts/check.mjs --production
```

Host 28.2 秒通过；Facade 22.2 秒通过；Renderer 核心 260.6 秒通过。定向套件最初 198 项通过、Minimap 7 项因旧测试没有等待绘制帧而失败；保留原断言、补齐时序后，Minimap 单独门禁 36.6 秒通过。生产门禁全部通过，227.9 秒（含架构、动效、所有核心套件、Renderer、preload、远端和 Web Host 生产包）。

首帧 overscan 的恢复帧 Long Task 未进行原生测量，不能认定这一性能目标已经达标。

## P1a：并行读取与可中断切换

Worker-A：`conversationWorkspace/{client,projectReads}`、`history/useSessionTitles`、`git/{useGitRepository,useGitSummary}`、`conversation/persistedSessionAgents` 及对应回归。归档首屏通过同工作区共享上下文与会话上下文并行；展示 DTO 缓存由连接级所有者持有，按 authority、工作区、会话和必要的语言/manifest hash 隔离；标题检查等待正文就绪。

Worker-B：`conversationWorkspace/Workspace`、`sidebar/AppSidebar`、`conversation/{ConversationPane,ConvoTranscript,conversationSwitchPhase,useConversationReading}` 及对应回归。独立侧栏选中态、延后正文切换，取消暖切强制淡入；锚点恢复完成后才结束 settling。提交后分配宿主和 Dock 资源，防止放弃渲染遗留资源。

预取仅响应 pointerdown，无悬停预取。取消能停止排队与结果回填；现有 StudioClient 查询协议无 AbortSignal，已下发的 Host 查询无法由此撤回。没有为取消扩大协议或复用 Facade。

定向命令：

```text
node .tools/build-cache/run.cjs node scripts/check.mjs --only renderer --suite conversationWorkspace --suite conversationSwitchPhase --suite ConversationPane.switch --suite useConversationReading --suite sessionSwitchPerformance --suite rendererPerformance --suite useSessionTitles --suite useGitRepository --suite useGitSummary --suite persistedSessionAgents
```

首轮 206 项通过、2 项冷草稿首发重试失败。根因是同一文档从草稿绑定为会话的元数据也被延后，重试读取了旧身份；现仅单主槽的跨文档切换允许延后，元数据绑定和 MDI 操作同步。原断言保留，修复后的 PersistentWorkbenchShell 套件 103.5 秒通过。

最终验证：

```text
node .tools/build-cache/run.cjs node scripts/check.mjs --only renderer --suite conversationWorkspace/client --suite conversationWorkspace/projectReads --suite committedResources --suite useGitRepository --suite useSessionTitles
node .tools/build-cache/run.cjs node scripts/check.mjs --production
node .tools/build-cache/run.cjs node scripts/check.mjs --only renderer --suite persistedSessionAgents --suite committedResources
```

以上全部通过，分别用时 39.1、156.3、36.9 秒。交叉核查覆盖了缓存隔离、根连接手动刷新、readonly/live manifest 分离及提交资源释放。新增每隔 50 ms 连续切换 10 个会话的行为回归；像素锚点误差 ≤ 3 px 和原生 Paint 仍未实测，因此暖切仍保留一帧 settling，没有贸然降为零帧。

## P1b 实施前的原生基线

使用 P1a 生产 Renderer 及桌面壳运行 `node .tools/build-cache/run.cjs node scripts/native-session-perf.mjs --cpu-profile --trace --verify-reading`。24 个合成会话，每个 160 条消息，共 8,205,192 字节。工作台已打开时导航按钮可能被卸载，因此采集脚本改为等待可见目录或导航操作。基线采集包括 12 次冷切、24 次 A/B 热切及 37 步快速切换。

原生回归在最终资源断言失败。45 秒空闲后仍有 10 个引擎、10 个 Store，实际挂载文档 1 个，脱离 DOM 的节点 0 个。草稿正确恢复，同一阅读行往返前后的偏移均为 −807.60 px。引擎在构造时向全局诊断表注册闭包，Store 还可能注册页面监听；React 放弃的渲染不会执行对应清理。P1b 将这些外部注册移到提交后启动引擎时，保持缓存正文首帧同步可读。重新采集的结果用于验证修复。

基线 trace 包含 12 次冷切和前 14 次暖切输入，其中 13 次在下一次输入前同时捕获正文提交和随后的 Paint。按输入到正文提交后首次 Renderer Paint 的口径，暖切 p95 为 254.6 ms。按输入到任意首次 Paint 的口径，14 次的 p95 为 36.2 ms。完整暖切阶段 Long Task 占墙钟时间的 15.30%，24 次就绪 p95 为 622 ms。本次基线未跑五轮长稳。后续采集减少高流量 trace 分类，另记正文实际揭示的提交时点，并保留原口径用于比较。

P1b 冻结的主槽位及 MDI 生命周期、状态重置与交叉审查范围见 [工作台视图生命周期清单](session-switch-view-lifecycle.md)。

## P1b 常驻视图与文档交接

- Worker-A 修改 `conversationWorkspace/{model,store,hosts}`、`dock/store` 和相应测试。主视图保留自己的键和宿主，文档保留草稿与独立工具。关闭对话浮窗时，有工具仍在使用的文档继续持有原工具节点，最后一个工具关闭后释放。Dock 一次提交范围和窗口归属，按需计算布局是否已改动。
- Worker-B 修改 `App`、`conversationWorkspace/{Workspace,Context,SessionSurface,PersistentWorkbenchShell,workspace.css}`、`workbench/{AppShell,WorkbenchCanvas}`、`composer/{ChipComposer,SessionReferences,useComposerCollisionCollapse}`、`annotations/Annotations`、`btw/useBtwSession`、`conversation/{ConversationPane,useConversation}` 和 `layout/{useWorkbenchLayout,useWorkbenchResizers}`。视图保留编辑器和正文的 DOM，按文档重建数据控制器。编辑器交接时恢复新文档草稿，捕获原归属的异步操作停止续发。布局测量及快捷键聚焦等到实际节点挂载。
- 总编排补齐 `workspaces/ExecutionTargets` 的旧 setter 隔离、主/子对话引擎和 Store 的提交后注册、目标选择请求的失效处理，以及 `scripts/native-session-perf.mjs` 的启动、trace 与资源检查。新增可见正文提交的 trace 标记，用于区分控制器得到数据和正文揭示。工作树中采集的 CPU 和 trace 不入库。
- 独立交叉核查及回归覆盖主区切换、草稿绑定、图片和锁芯片、同页中英切换、未完成的首发请求、预览往返、窗口停靠、工具和订阅释放。发现并修复了过期元数据导致草稿行消失、浮窗关闭导致独立工具重建、布局订阅未绑定，以及返回空草稿时焦点落到窗口容器的问题。

已执行的阶段门禁：

```text
node .tools/build-cache/run.cjs node scripts/check.mjs --only renderer --suite conversationWorkspace --suite ChipComposer --suite dock --suite i18n
node .tools/build-cache/run.cjs node scripts/check.mjs --production
node .tools/build-cache/run.cjs node scripts/check.mjs --only renderer --suite rendererPerformance --suite subagentConversationEngine --suite conversation/conversation.test --suite useConversation --suite Annotations --suite PersistentWorkbenchShell --suite ExecutionTargets
node .tools/build-cache/run.cjs node scripts/native-session-perf.mjs --cpu-profile --trace --verify-reading
```

四项依次通过。指定 Renderer 切片 159.6 秒、生产门禁 182.3 秒、引擎及补充回归 117.8 秒。Windows 原生记录 `run-ceEYfB` 完成 12 次冷切、24 次 A/B 暖切、37 步快速切换和空闲回收，无页面错误。最终引擎、Store、挂载文档均为 1，`real.detachedNodes=0`；恢复相同行的偏差为 0 px，草稿恢复正确。

性能仍有回退。24 次暖切中，首次任意 Paint p95 为 95.6 ms；从输入到控制器正文提交后首次 Paint 为 393.4 ms，到实际正文揭示后首次 Paint 为 537.3 ms。Long Task 占 34.67%，就绪 p95 为 1027.6 ms。基线 trace 未覆盖所有暖切，且两次采集的 trace 分类有所不同；P1b 不能据此声称提速。新 trace 覆盖整个暖切阶段，作为 P2 的同口径对照。P2 应同时检查正文编译、水合及命中缓存的路径。此次原生只覆盖 Windows 独立离线 Host。
