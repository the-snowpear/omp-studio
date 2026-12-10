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

## P2a 历史正文编译缓存与分批水合

本阶段由两位全新子代理分别执行。阶段基线为 `227e44c`。

- Worker-A 修改 `conversation/{conversationStore,conversationEngine,subagentConversationEngine}`、主引擎及 `useConversation` 行为测试，以及原生分析脚本 `scripts/native-session-perf-summary.py`。小首屏保持同步。大页按条数、估算字节和时间预算分批准备可缓存的行；每一批让出主线程，检查引擎是否仍然有效。Host 重新校验与已有首屏的准备可以并行。最终一次性提交当前文档的结果。
- Worker-B 修改 `conversation/{markdown,markdownHistory,conversationViewModel,ConversationItemView,UserMessageBody}`、`composer/SessionReferenceDialog`、Renderer 依赖声明与锁文件。历史块复用编译后的 HAST，缓存完整源文校验哈希碰撞，React 在当前语言和 AtomContext 中生成元素。流式及可变文档维持原解析路径。缓存限 256 条与估算 8 MiB，命中、未命中及占用可观测。
- 总编排修改 `conversationWorkspace/{client,projectReads,hosts,Workspace}` 和相关行为回归。首屏读取按工作区和会话核对在途结果，避免无关侧栏刷新阻止归档正文写入缓存；保留目标写入和重同步的失效边界。主槽按视图绑定，切换文档时编辑器一直连接在同一个 DOM 容器，避免移出再插回造成失焦与重新布局。
- 交叉审查修复了大页准备串行阻塞归档校验的问题，补测旧读取迟到、用户切走和实际流式消息关闭流式外观等边界。HAST 测试覆盖哈希碰撞、两种淘汰上限、GFM、URL/原始 HTML、代码块、静态偏移、预览、Atom 与语言切换。

验证命令：

```text
node .tools/build-cache/run.cjs node scripts/check.mjs --only renderer --suite conversationWorkspace --suite dock/store
node .tools/build-cache/run.cjs node scripts/check.mjs --only renderer --suite conversation/conversation.test --suite conversationStore --suite subagentConversationEngine --suite useConversation
node .tools/build-cache/run.cjs node scripts/check.mjs --only renderer --suite markdownHistory --suite conversation/markdown --suite UserMessageBody --suite CommandBlock --suite sessionReference
node .tools/build-cache/run.cjs node scripts/check.mjs --production
node .tools/build-cache/run.cjs node scripts/native-session-perf.mjs --cpu-profile --trace --acceptance --verify-reading
```

Windows 使用本机 Playwright 1.62.1 与 Electron 43.8.8。原生长稳每轮切换 20 次，再返回同一个会话，静置 120 秒；不强制 GC。所有阶段只使用合成数据。

### 原生对照与 P2b 决策

以下表格同时保留扩展测试修复前和最终生产包的两次测量，交付以最右列为准。

| 生产 Renderer，Windows 独立离线 Host | P1a 基线 | P1b | P2a 首次 | P2a 最终 |
| --- | ---: | ---: | ---: | ---: |
| 输入 → 首个任意 Paint p95 | 36.2 ms（14） | 95.6 ms（24） | 37.2 ms（24） | 122.3 ms（24） |
| 输入 → 正文控制器提交后的首次 Paint p95 | 254.6 ms（13） | 393.4 ms（24） | 152.9 ms（24） | 375.1 ms（24） |
| 输入 → 可见正文提交后的首次 Paint p95 | 未设标记 | 537.3 ms（24） | 297.3 ms（24） | 472.9 ms（24） |
| 正文准备完成 p95 | 622.0 ms | 1027.6 ms | 655.1 ms | 797.0 ms |
| 暖切主线程 Long Task 占比 | 15.30% | 34.67% | 8.56% | 24.62% |
| 暖切直接显示缓存正文 | 22 / 24 | 12 / 24 | 22 / 24 | 22 / 24 |

括号内为 trace 匹配到的样本数。Paint 是同一 Renderer 主线程提交后的 Chromium 绘制代理指标；不可直接解读为像素已提交到显示器。P2a 首次采集的前两次暖切经过冷切扫描，打开过的 13 个 ID 超过首屏缓存的 12 项上限。只计算随后连续命中的 22 次，正文控制器、可见正文 Paint p95 分别为 117.4 ms、138.1 ms。整个暖切阶段共 16,893.3 ms，Long Task 合计 1,446 ms。HAST 在这个阶段没有新增 miss。

长稳记录 `run-fZXrtG` 共 785 次应用采样，页面错误 0。五轮 Electron 进程树私有工作集峰值依次为 829.06、894.60、791.85、917.24、819.66 MiB。最高值比第一轮峰值高 88.18 MiB，比运行前空闲峰值高 30.85 MiB。五轮的完整进程采样数为 79、78、77、78、76，无缺失。最终引擎、Store、挂载文档各 1，脱离 DOM 节点 0；草稿恢复正确，同一阅读行恢复偏差 0 px。最终 HAST 为 57 项、估算 916,396 字节，累计命中 3,317 次、未命中 57 次。

**P2b 不启动。** 两次五轮内存结果均通过门槛，两轮的正文 Paint 与 Long Task 均超目标。首次采集的剖析如下。对输入到可见正文 Paint 的 8,492 个非空闲 CPU 样本按生产源映射还原，有 1,600 个位于 `getBoundingClientRect`。其中 `NavRail.tsx:96` 占 537 个、`useWorkbenchLayout.ts:75` 占 390 个、`useComposerCollisionCollapse.ts:11` 占 357 个、`ConversationVirtualList.tsx:141` 占 242 个。可观察的开销分布在多个布局与测量调用点，证据不足以判定单纯正文面板重建是主要瓶颈。保留当前 React 版本与单视图方案。macOS、Linux、SSH 和在线 Runtime 的性能未在这次 Windows 原生实验中测量。

可使用下列命令从同一 trace、report 和 Windows 进程采样重算结果。原生 CPU profile 与 trace 位于工作树 `tmp/native-p2/run-fZXrtG/`，`tmp/p2-symbols/assets/` 为同版本生产资源的离线源映射。

```text
python -X utf8 scripts/native-session-perf-summary.py tmp/native-p2/run-fZXrtG --maps tmp/p2-symbols/assets
```

### 扩展测试与起点复核

P2 的工作区、宿主归属和首屏缓存切片通过（252.5 秒）；水合行为切片通过（103.2 秒）；最终 Markdown 定向切片通过（65.8 秒）；P2a 生产门禁通过（233.5 秒）。

随后执行 `node .tools/build-cache/run.cjs node scripts/check.mjs --all`。Host 测试使用的 Windows 临时目录经过 junction，导致工作区路径比较不一致和模拟 POSIX 套接字路径过长。用 `OMP_STUDIO_BUILD_CACHE_ROOT=D:/Project/.codex-build/ss` 重跑全 Host 套件后通过。

在独立的临时目录用 `git archive 0b719490 apps/renderer package.json tsconfig.base.json` 提取起点源码，复用本机已安装的依赖，重跑首轮失败的 11 个 Renderer 文件。以下 9 个文件共有 18 项失败，在起点逐项复现：`SettingsPage`（6）、`RuntimeSettings`（3）、`ExplorerTree`（2）、`SettingsSecondBatch`（2），以及 `App.btwRouting`、`BtwDraft`、`RuntimeCatalogPanes`、`ChangeFileIcons` 和 `microphoneAccess`（各 1）。桌面预加载全量测试也有一项起点清单差异：开发提交 `686c192b` 已加入 `fetchProviderIcon`，对应的方法名断言没有列入；协议和桌面实现未在本分支改动。

扩展测试还发现两项本次虚拟列表跳转回归。父级滚动容器的 ref 尚未绑定时，子组件尝试在 layout effect 中订阅跳转事件，导致请求失败。监听改在提交后注册；隐藏节点跳转、保留展开状态、锚点恢复和 Shell 套件连同性能 recorder 均再次通过（142.8 秒）。旧版单文档工作台直接渲染自己的 Canvas，只有多文档视图进入持久展示树。

```text
node .tools/build-cache/run.cjs node scripts/check.mjs --only renderer --suite conversationReveal --suite useConversationReading --suite PersistentWorkbenchShell --suite App.navigation --suite sessionSwitchPerformance --suite rendererPerformance --suite useConversation --suite conversation/conversation.test
OMP_STUDIO_BUILD_CACHE_ROOT=D:/Project/.codex-build/ss node .tools/build-cache/run.cjs node scripts/check.mjs --all --production
```

最终 `--all --production` 在短的 D 盘缓存路径下完成架构、动效、Host 全部测试以及 Renderer、preload、Web Host、远端 Host 产物构建。该全量命令退出码为 1：桌面有前述 1 项接口清单差异；Renderer 为 2,912 通过、21 失败（共 378 个测试文件）。其中 18 项在起点源码的同一用例中失败。另外 3 个文件为 `Workspace.integration`、`App.dockDraftSession` 和 `websiteEmbed`，使用 `--only renderer --suite Workspace.integration --suite App.dockDraftSession --suite websiteEmbed` 串行于全量检查之后复核，全部通过（171.8 秒）。主导航、虚拟列表跳转在最终全量中均通过。未修改不相关的界面、preload 或测试断言来改变这些结果。

### 最终生产包的原生复验

最后一次完整原生验收 `run-nQp4ND` 使用修复跳转监听、保留旧版单文档直接渲染路径之后的生产包，同样录有 12 次冷切、24 次暖切、快速切换、五轮长稳、阅读和草稿恢复。脚本通过，827 次应用采样，页面错误为 0。实测暖切正文控制器 Paint p95 375.12 ms，可见正文 Paint p95 472.87 ms，首次任意 Paint p95 122.28 ms，Long Task 占比 24.619%。仅计 22 次首屏缓存命中，可见正文 p95 仍为 375.12 ms。两个 P2a 实验的暖切缓存命中次数相同，采集时间和最终代码有差异，不能仅据此将延迟波动归因于这两个修复。

五轮进程树私有工作集峰值依次为 842.89、894.66、802.57、918.70、824.38 MiB，最高比第一轮增加 **75.81 MiB**，比运行前空闲峰值增加 101.63 MiB。最终引擎、Store 和挂载文档各 1，脱离节点 0；草稿恢复正确，阅读锚点偏差 0 px。最终 HAST 57 项、估算 916,396 字节、命中 3,328 次。

最终 trace 有 14,885 个从输入至可见正文绘制的非空闲 CPU 样本，其中 3,339 个在 `getBoundingClientRect`。直接调用位置包括导航栏 947 个、工作台布局 826 个、编辑器工具栏 725 个、虚拟列表行测量 405 个。离线符号构建的主 Renderer JS 与实测资源 SHA-256 一致。第二轮剖析同样未证明正文面板重建是主要瓶颈。P2b 决策维持不启动。可复核 `tmp/native-p2-final/run-nQp4ND/{report.json,renderer-switch.trace.json,main-cold.cpuprofile,processes.jsonl}`，或执行：

```text
python -X utf8 scripts/native-session-perf-summary.py tmp/native-p2-final/run-nQp4ND --maps tmp/p2-final-symbols/assets
```

## P2a 返工：热切首帧与工作台布局

起点为 `03abc13a`。本次在 Windows 的原生 Electron 生产 Renderer 上验收。每次运行都另建 profile 和 24 份合成归档，先冷切 12 次，再在两个会话之间切换 24 次。

1. 导航栏只在 `collapsed` 真正改变时追踪动效。逐帧回调取最新的 Dock 和测量函数。壳层单独更新 DOM 的文档归属，导航和背景只订阅自己显示的属性。
2. 工作台按 DOM 节点保存布局，比较 CSS 变量与分隔条的 ARIA 值后才写入。宽版面板和顶栏从 ResizeObserver 读取宽度。Composer 按实际控件及尺寸缓存各档所需宽度，在同一帧完成读取再选档。Minimap 的激活标记与滚动同步合并。虚拟列表复用同列宽和字体下的实测行高，移除 ref 绑定时的重复行高测量。
3. 主槽在选中通知前保存离场文档的阅读位置。已提交的宿主和 Dock 可在切换提交中直接绑定下一份文档。命中可绘制正文时同步切入，离底时先定位再揭示，贴底时直接显示。归档复查、冷切与大页分批读取仍各自受文档生命周期约束。
4. 工作台、Canvas、编辑器和工具栏直接渲染到常驻视图。弹窗、队列、表单及未决请求按文档代次隔离。草稿交接从离场编辑器读取，并保存编辑中的队列项。已绑定项目的文档切到另一项目后，各项目分别保有草稿，首次给草稿绑定项目则沿用原槽。
5. 在会话滚动区、项目列表和导航栏内部裁切层设置 `contain: layout style`。工作台页面槽直接使用已有页面状态，不再从后代的 `:has()` 推断页面是否打开。Composer 的弹层与固定定位菜单仍使用原定位容器。

交互回归覆盖缓存命中首次提交时的正文与草稿、输入焦点、图片解码中的编辑、锁芯片与语言切换、旧命令回执、离底阅读、浮窗与拖动停靠。独立 Chrome 158 使用真实工具栏 hook 和 CSS，在宽度、字号、密度、中英文与矮窗组合下交叉测量 280 次，四档选择均与逐档实测一致。

### 原生采样揭示的两处回归

第一次返工采样 `run-8X77Mp` 的 22 次命中都在首个 Paint 显示目标正文，p95 仍有 150.25 ms。每次恰有 5 次涉及至少 900 个元素的 `UpdateLayoutTree`，22 次共 1,950.00 ms。第 21 步从输入到正文标记用时 71.01 ms，再到该 Paint 用时 79.24 ms。采样栈指向 Dock 卡片卸载时的滚动扫描、虚拟列表初次绑定时的尺寸读取，以及 Minimap 的视口测量。

额外启用 Chromium 样式失效追踪的短轮 `smoke-hJHOt3` 记录了 14 次 `div#root` 的整棵子树失效，关联选择器为 `.page-body:has(.cap-layout) > .page-wide > :not(.cap-layout)`。能力中心改用现成的 `data-route` 和页面局部 class，Web 控制条在停靠时显式标记自己的父容器。Dock 现在只在槽位实际变化时记滚动、测宿主几何，同一批测量复用祖先尺寸。虚拟列表从滚动容器已观测的尺寸起步，Minimap 先读取一份滚动数据再写滑块。短轮包含额外的高开销追踪类别，延迟对照使用常规 trace。

`run-8X77Mp` 的草稿内容恢复，但新增的原生焦点断言失败。焦点事件证实，同一主槽选择另一会话时，壳主动聚焦了窗口容器；冷加载还会因设置 `inert` 让 Chromium 把焦点移到 `body`。主槽现只在需要时请求窗口焦点，并在冷加载结束后尊重用户最新的焦点选择。单独短轮验证 A → 冷 B → 暖 A 保持同一编辑器，等待期间主动选中的侧栏按钮也保留了焦点，非贴底阅读偏差为 0.20 px。

### 最终构建与计时口径

`npm run check -- --only renderer` 通过，254.2 秒。`npm run check -- --production` 通过，232.8 秒，含架构、选择器、动效、类型、核心测试和生产产物。定向回归包括切换和资源归属 83 项、Dock 88 项、队列和正文 65 项、导航与壳订阅 14 项，以及 Web 控制条、虚拟列表与 Minimap 37 项。各切片有重叠，不将它们相加当作独立用例数。验证命令使用 checkout 的 `.tools/build-cache/run.cjs` 与短路径 `OMP_STUDIO_BUILD_CACHE_ROOT=D:/Project/.codex-build/ss`。

原生运行使用 Windows、Electron 43.8.8、Playwright 1.62.1、独立离线 Host 和合成会话。脚本记录的运行形态是 `production-renderer/development-electron-shell`，使用生产 Renderer 与仓库编译的桌面主进程。采集共用同一生产包，91 份 JavaScript 资源与离线符号构建的 SHA-256 逐一匹配。每组 p95 取排序后的第 `ceil(0.95 × n)` 个样本。首屏命中用应用记录的 `conversation.cacheDisplay` 对齐输入序号。计时分为从 `session-switch-input` 到提交后首次 Renderer Paint、以及从提交标记本身到该 Paint。前段包含输入分发和 React 提交，后段反映提交后的绘制等待。

样式统计仅截取 22 次命中从输入到可见正文 Paint 的窗口。`elementCount ≥ 900` 用于复核原 trace 中每次涉及约 1,000–1,190 个元素的全树更新；同时保留全部 `UpdateLayoutTree` 的次数、耗时和元素数，避免将较小的实际重算算作零开销。Long Task 使用完整 24 步暖切墙钟时间作为分母。采样器从已有 Windows 进程清单中记录 Node 编译和测试进程数。短轮 `run-vUCXCm` 在 8 次暖切进程采样中有 5 次检测到并发任务，其延迟不用于正式复测对照。

复算时在工作树根目录执行以下命令。三个正式样本分别位于 `tmp/native-rework-v2-five/run-pVvS7W/`、`tmp/native-rework-confirm/run-U25GNj/` 和 `tmp/native-rework-quiet/run-yOgAva/`，各含 `report.json`、`renderer-switch.trace.json` 与 `processes.jsonl`。`--style-invalidations` 仅用于追踪选择器失效的诊断短轮。

```bash
export OMP_STUDIO_BUILD_CACHE_ROOT=D:/Project/.codex-build/ss
export PLAYWRIGHT_MODULE=C:/Users/123/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright-core
node .tools/build-cache/run.cjs npm run check -- --only renderer
node .tools/build-cache/run.cjs npm run check -- --production
(cd apps/renderer && node ../../.tools/build-cache/run.cjs node ../../node_modules/vite/bin/vite.js build --sourcemap hidden --outDir ../../tmp/rework-v2-symbols)
OMP_NATIVE_PERF_OUTPUT=D:/Project/.codex-build/session-switch-performance/tmp/native-rework-v2-five node .tools/build-cache/run.cjs node scripts/native-session-perf.mjs --cpu-profile --trace --acceptance --verify-reading
OMP_NATIVE_PERF_OUTPUT=D:/Project/.codex-build/session-switch-performance/tmp/native-rework-confirm node .tools/build-cache/run.cjs node scripts/native-session-perf.mjs --cpu-profile --trace --acceptance --verify-reading
OMP_NATIVE_PERF_OUTPUT=D:/Project/.codex-build/session-switch-performance/tmp/native-rework-quiet node .tools/build-cache/run.cjs node scripts/native-session-perf.mjs --cpu-profile --trace --acceptance --verify-reading
python -X utf8 scripts/native-session-perf-summary.py tmp/native-rework-v2-five/run-pVvS7W --maps tmp/rework-v2-symbols/assets
python -X utf8 scripts/native-session-perf-summary.py tmp/native-rework-confirm/run-U25GNj --maps tmp/rework-v2-symbols/assets
python -X utf8 scripts/native-session-perf-summary.py tmp/native-rework-quiet/run-yOgAva --maps tmp/rework-v2-symbols/assets
```

### Paint 与 Long Task 对照

以下 A 为 `run-pVvS7W`，B 为 `run-U25GNj`，C 为 `run-yOgAva`。每次都完成五轮长稳。冷切阶段分别采样 9、11、9 次，暖切阶段各采样 8 次，均未检出同时运行的 Node 构建或测试。三次 `coldReadyMed` 的最大值比最小值高 7.7%。表中的 Paint 单位为 ms，每格依次为 p50 / p95。

| 22 次首屏命中 | `coldReadyMed` | 输入 → 任意 Paint | 输入 → 正文提交后 Paint | 输入 → 可见正文提交后 Paint | 完整暖切 Long Task 占比 |
| --- | ---: | ---: | ---: | ---: | ---: |
| P2a 首次 `run-fZXrtG` | 721.80 | 34.34 / 37.23 | 109.77 / 117.37 | 110.54 / 138.05 | 8.560% |
| P2a 最终 `run-nQp4ND` | 1,002.05 | 86.83 / 122.28 | 258.28 / 375.12 | 258.28 / 375.12 | 24.619% |
| 返工 A | 620.55 | 59.54 / 71.99 | 59.54 / 71.99 | 59.54 / 71.99 | 1.339% |
| 返工 B | 578.05 | 52.61 / 79.21 | 52.61 / 79.21 | 52.61 / 79.21 | 1.072% |
| 返工 C | 576.30 | 62.17 / 78.80 | 62.17 / 78.80 | 62.17 / 78.80 | 1.740% |

三次正式采集的 66 次命中均逐一匹配到同一结果：目标正文已出现在首个 Paint。只看**提交标记到 Paint**，A 的正文为 30.20 / 36.53，可见正文为 30.63 / 36.92；B 分别为 27.08 / 38.85 和 27.44 / 39.27；C 分别为 30.82 / 42.50 和 31.41 / 42.99。正文 ≤40 ms 的 p95 门槛通过两次，可见正文 ≤50 ms 通过三次。从用户输入开始计时，三次均超出 40 / 50 ms。A、B、C 的暖切 Long Task 分别为 209 / 15,604.8、172 / 16,042.2、292 / 16,777.3 ms，都低于 5%。

| 全部 24 步，含第 1、2 步未命中 | 输入 → 任意 Paint | 输入 → 正文提交后 Paint | 输入 → 可见正文提交后 Paint |
| --- | ---: | ---: | ---: |
| P2a 首次 | 34.34 / 37.23 | 110.26 / 152.89 | 110.82 / 297.26 |
| P2a 最终 | 85.52 / 122.28 | 260.60 / 375.12 | 260.60 / 472.87 |
| 返工 A | 58.09 / 71.99 | 60.15 / 95.38 | 60.15 / 220.17 |
| 返工 B | 52.00 / 79.21 | 54.77 / 82.40 | 54.77 / 202.62 |
| 返工 C | 58.84 / 78.80 | 62.46 / 82.62 | 62.46 / 199.78 |

例如 B 第 2 步首次任意 Paint 在 16.22 ms，正文提交在 79.44 ms，随后 Paint 在 81.51 ms。可见正文标记在 190.97 ms，随后 Paint 在 202.62 ms。这一步经过未命中时的正文过渡与定位。A 第 1 步对应的正文和可见正文 Paint 分别为 99.39 和 220.17 ms。冷切阶段先扫描 12 个会话，首屏缓存仍保留既有的 12 项上限。参见 `conversation/ConversationPane.tsx:292` 的定位流程与 `conversation/conversationSwitchPhase.ts` 的冷切状态机。

### 样式重算与剩余的首帧时间

| 命中窗口，共 22 次 | `UpdateLayoutTree` 总数 | 其中 ≥5 ms | `elementCount` 中位数 | 累计样式耗时 | 每次切换涉及 ≥900 元素的次数 |
| --- | ---: | ---: | ---: | ---: | ---: |
| P2a 首次 | 353 | 160 | 9 | 1,320.59 ms | 7–10 |
| P2a 最终 | 377 | 183 | 9 | 3,434.35 ms | 7–10 |
| 返工 A | 66 | 19 | 130 | 207.13 ms | 0 |
| 返工 B | 66 | 18 | 130 | 205.64 ms | 0 |
| 返工 C | 66 | 22 | 130 | 243.25 ms | 0 |

三次采集的每次命中都触发 3 次局部更新。A、B 单次最多 278 个元素，C 为 300 个；≥5 ms 更新的元素数中位数分别为 278、278、300。返工前的中位数 9 同时包含许多很小的更新，最后一列直接给出原全树热点是否还存在。

A、B 命中样本的输入 → Paint p95 都落在第 8 步。下表给出同一 Renderer 主线程上的实际 trace 时点。样式、布局与 PrePaint 列为 Chromium 事件耗时，源位置为相应区间的主要符号化采样栈。帧回调耗时包含其内部的样式及布局事件。

| 第 8 步，自输入计时 | 返工 A | 返工 B | 源位置与操作 |
| --- | --- | --- | --- |
| 虚拟列表首次滚动定位 | 21.73 ms 开始，样式 6.34 ms，布局 3.78 ms | 19.81 ms 开始，样式 7.27 ms，布局 4.82 ms | `ConvoTranscript.tsx:538` 按行高上下文绑定 `ConversationVirtualList.tsx:105`。TanStack `virtual-core/src/index.ts:942` 在 `_willUpdate` 调用 `scrollTo`，实测栈落在发行包 `dist/esm/index.js:153`。两轮均涉及 278 个元素 |
| 查找视口内阅读块 | 32.97 ms 开始，PrePaint 1.38 ms | 32.54 ms 开始，PrePaint 9.55 ms | `conversationReflow.ts:89` 的 `visibleBlock`，实际命中栈为第 92 行调用的 `elementFromPoint` |
| 可见正文标记 / 正文控制器标记 | 35.07 / 35.46 ms | 43.69 / 44.16 ms | `ConversationPane.tsx:443`、`useConversation.ts:42` |
| 标记后的局部更新、事件分发 | 53.23 ms 开始，30 元素样式 1.36 ms；57.17 ms 开始分发 6.34 ms | 62.54 ms 开始，30 元素样式 1.21 ms；65.35 ms 开始分发 6.37 ms | 对应区间主要样本标记为 Chromium `(program)`，trace 未提供更细的业务函数归属 |
| 重排快照帧 | 63.66 ms 开始，回调 5.57 ms，含 130 元素样式 2.71 ms、布局 2.58 ms | 71.83 ms 开始，回调 5.32 ms，含 130 元素样式 2.78 ms、布局 2.26 ms | `conversationReflow.ts:174` 的 `snapshot`，第 177 行读取 `host.getBoundingClientRect().width` |
| 首个 Paint，已含目标正文 | **71.99 ms** | **79.21 ms** | 从各自正文标记再到该次 Paint 用时 36.53、35.05 ms。分段 p95 与整步 p95 分别从各自样本分布计算 |

22 个命中窗口的 `getBoundingClientRect` 直接调用者按 CPU 样本计数。P2a 最终的前四位是 `NavRail.tsx:96`（838）、`useWorkbenchLayout.ts:75`（765）、`useComposerCollisionCollapse.ts:11`（662）和 `dock/hosts.ts:326`（251）。返工 A 的全部调用者为 `conversationReflow.ts:174`（176）、`:63`（2）和 `ConversationMinimap.tsx:624`（1）；B 为 `conversationReflow.ts:174`（168）、`:63`（1）。按相邻样本时间估算，A / B 落在虚拟列表 `scrollTo` 的累计时长为 209.89 / 211.66 ms，落在重排快照栈的为 96.36 / 94.24 ms。这些是采样归属，与表中的 Chromium 事件存在重叠。

C 的输入 → Paint p95 落在第 12 步。`scrollTo` 栈在 24.43 ms 开始的 300 元素样式与布局分别用了 9.78、6.66 ms；正文提交在 45.93 ms；`conversationReflow.ts:174` 的帧回调在 72.17 ms 开始，用了 4.42 ms；78.80 ms 首次绘制。**正文提交 → Paint p95 超过 40 ms 的样本**是第 18 步：正文标记在 28.94 ms，56.60 ms 开始的局部样式为 1.72 ms，60.15 ms 开始的事件分发为 4.94 ms，65.18 ms 开始的 `conversationReflow.ts:174` 帧回调为 4.21 ms（其中样式 2.37 ms、布局 1.70 ms），到 71.43 ms 绘制。原始 trace 按微秒计算，提交后 p95 为 42.50 ms。C 的 `boundingRectCallers` 为 `conversationReflow.ts:174`（158）、`ConversationVirtualList.tsx:99`（1）、`ConversationMinimap.tsx:624`（1）。

### 五轮内存与功能底线

| 完整 Windows 原生运行 | 各轮进程树私有工作集峰值（MiB） | 最高值较第一轮增量 | 阅读锚点误差 | 最终引擎 / Store / 挂载文档 / 脱离节点 |
| --- | --- | ---: | ---: | --- |
| P2a 最终 | 842.89、894.66、802.57、918.70、824.38 | +75.81 MiB | 0 px | 1 / 1 / 1 / 0 |
| 返工 A | 770.10、743.48、737.56、749.32、765.60 | **0.00 MiB** | 0.20 px | 1 / 1 / 1 / 0 |
| 返工 B | 754.73、732.02、756.73、727.45、745.92 | **+2.00 MiB** | 0 px | 1 / 1 / 1 / 0 |
| 返工 C | 764.43、737.66、753.54、736.76、748.95 | **0.00 MiB** | 0 px | 1 / 1 / 1 / 0 |

A、B、C 的各轮有效进程样本分别为 71、68、69、71、69，69、66、66、66、65，以及 65、69、65、67、70，均无工作集样本缺失。三次的草稿隔离、内容恢复和编辑器焦点检查均通过，页面错误均为 0。三次暖切的历史 Markdown HAST 缓存均新增 264 次命中、0 次未命中。整场累计比例为 A 97.04%（2,063 命中、63 未命中），B、C 均为 98.37%（2,049 命中、34 未命中），P2a 最终为 98.32%。

本项目的构建和单测在正式采集之前结束。计时窗口之外，Windows 采样器在 A 的第 1、2、4 个内存轮次检出其他 Node 构建或测试，B 的第 1 轮有 18 个此类采样点，后四轮为 0。额外复核 C 的第一内存轮为 0，第 2–5 轮分别有 20、65、62、14 个采样点检出其他任务。三次内存结果均满足 200 MiB 上限，整机独占条件下的连续五轮内存结果尚未验证。

## 暖切虚拟列表复用实验与 Minimap 绘后同步（2026-12-10）

最终产品代码为 `c76aa4d`。定向测试 11 个文件共 111 项通过。Renderer 和生产门禁分别用时 208.4 秒和 177.6 秒，均通过。真实 Chromium 中，段落、代码和展开工具卡分别在窗口宽度变化时偏移 0.50、0、0 px，字号变化时偏移 0.3125、0.3125、0.390625 px，六组与基线逐项一致。`ConversationMinimap.tsx:776` 将行变化、可见圆点变化、ResizeObserver 请求合并成一次 rAF 后的窗口任务，在首帧之后读取几何。滚动、拖动与点击沿用各自的交互入口。新测试在推进一帧之后、执行定时任务之前断言未读取行几何，并验证此期间的滚动事件能立即更新。`conversationReflow.ts` 沿用 `82ae9870`。

### 虚拟列表止损依据

`95189298` 去掉列表的会话 React key，按面板和会话隔离行 DOM、行高估算、待决跳转及锚点，并跳过列表上方兄弟未变时仅由行数引起的 margin 测量。`run-xHK6DD`、`run-2fMExc` 均在首次从会话 12 回到 0 时出现 29 次新的 HAST 未命中。TanStack 的滚动容器没有改变，首个渲染窗口仍沿用离场文档的像素偏移。

`38d98cf2` 改为使用目标文档自身的估算底部或保存的阅读位置计算首个连续窗口，在文档提交后更新虚拟列表偏移。五组原生暖切都实现了首屏缓存 22/24 命中，22 次命中的第一帧 Paint 都已含目标正文，全树更新为零。基线暖阶段测过 208 条行高、13 个上下文；实验版为 448 条、13 个上下文。实验版暖阶段新增 168 次 HAST 命中、0 次未命中，基线为 264 次、0 次。六组真实 Chromium 段落、代码块和展开工具卡的字体/窗口缩放误差均在 0.50 px 以内。

实验组 `run-J1ZHvZ` 在离底锚点 `b51ca6a5` 上从期望 −1071.79999 px 恢复到 −1072.20001 px，误差 0.40002 px。现有 `82ae9870` 三份原始记录均为 0 px。`run-4mh8Xc`、`run-J1ZHvZ` 和 `run-vbmCI6` 的五轮私有工作集峰值相对第一轮增量分别为 +0.99、+24.05、0.00 MiB，三组都在部分内存轮次检测到外部构建/测试，不能单凭这些增量归因泄漏。用户指定了 0 px 切换锚点和 0 MiB 内存增量，两次列表实验保留在 Git 历史，交付分支已恢复文档级虚拟列表和原有定位路径。

实验组自身的 CPU 收益可从暖切冷/暖进程采样分别为 0/11、0/8 的 `run-4mh8Xc` 复核。`coldReadyMed` 为 675.45 ms，22 次命中的输入 → Paint 为 49.46 / 66.98 ms，正文提交 → Paint 为 18.86 / 27.50 ms，可见提交 → Paint 为 20.24 / 28.16 ms，暖段 Long Task 为 1.808%。每次命中两次局部 `UpdateLayoutTree`，累计 209.36 ms，最大 407 元素。TanStack 原生 `scrollTo` 未采到样本，Minimap 全栈累计 3.16 ms。第 21 步输入后 17.56 ms，`useConversationScroll.ts:133` 的跟底路径触发 407 元素的局部样式更新 12.72 ms、布局 8.36 ms，正文标记在 39.48 ms，首个 Paint 在 66.98 ms。其他四组实验暖切进程采样均有干扰。

### 交付版本原生对照

在同一 Windows 主机使用原生 Electron、生产 Renderer 和编译的桌面壳。每次新建离线 profile 和 24 份合成归档，每份 160 条消息。`coldReadyMed` 为 12 次冷切就绪耗时中位数。Paint 仅取 22 次缓存命中，以应用的 cacheDisplay 事件匹配输入序号；每格为 p50 / p95，单位 ms。Long Task 以完整 24 步暖切墙钟时间为分母。热点耗时按输入到可见正文 Paint 窗口截断相邻 CPU 样本间隔，分别累计有 TanStack 祖先的原生 `scrollTo` 和有 Minimap 源帧的样本。两者均为采样归属时间。进程干扰列在下表按冷切、暖切依次给出检测到并发的采样数/总数。

| 构建与运行 | coldReadyMed | 点击 → 正文 Paint | 正文提交 → Paint | 可见提交 → Paint | Long Task | scrollTo / Minimap 累计 ms | 冷切 · 暖切干扰 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 基线五轮 `run-lrpErT` | 594.05 | 53.38 / 73.09 | 29.58 / 41.01 | 29.79 / 41.28 | 0.756% | 222.92 / 82.66 | 0/11 · 0/9 |
| 基线独立 `run-2lXXJc` | 586.95 | 50.53 / 84.61 | 30.18 / 50.10 | 30.44 / 50.35 | 1.882% | 192.27 / 88.37 | 0/14 · 0/10 |
| 旧包同机 F `run-R1Ba7D` | 518.35 | 24.44 / 28.35 | 13.04 / 15.02 | 13.24 / 15.28 | 0.000% | 96.92 / 43.76 | 0/9 · 0/8 |
| 交付五轮 A `run-qliW2h` | 543.50 | 49.78 / 58.56 | 26.98 / 29.97 | 27.32 / 30.27 | 0.000% | 211.35 / 14.41 | 0/10 · 0/9 |
| 交付独立 B `run-ajymfh` | 541.65 | 23.91 / 26.02 | 13.06 / 14.78 | 13.19 / 14.94 | 0.000% | 85.94 / 4.14 | 0/9 · 0/7 |
| 交付五轮 C `run-U8p5CZ` | 529.40 | 23.98 / 26.81 | 13.07 / 14.93 | 13.23 / 15.24 | 0.000% | 88.16 / 5.25 | 0/8 · 0/8 |
| 1.5 倍五轮 D `run-Z4Lyu9` | 518.80 | 23.61 / 27.45 | 12.80 / 15.57 | 12.96 / 15.72 | 0.000% | 86.00 / 8.19 | 0/9 · 0/7 |
| 1.5 倍独立 E `run-WlcaMB` | 528.05 | 23.34 / 26.46 | 12.70 / 14.87 | 12.87 / 15.03 | 0.000% | 85.82 / 3.15 | 0/9 · 0/8 |

A、B、C 使用当时系统的 1282 × 802、设备像素比 1.25。D、E 在临时驱动的 Electron 启动参数中加 `--force-device-scale-factor=1.5`，实际窗口与旧基线同为 1280 × 802、设备像素比 1.5。所有交付版本运行均使用同一生产包和 SHA-256 匹配的 91 份离线符号资源。

| 运行 | 局部样式次数（≥5 ms） | 元素数中位 / 最大 | 样式总计 ms | 阅读误差 px | 五轮峰值 MiB | 相对首轮 MiB | 各内存轮次并发采样 / 总数 |
| --- | ---: | ---: | ---: | ---: | --- | ---: | --- |
| A | 66（21） | 130 / 300 | 211.74 | 0.00 | 778.77、748.73、794.49、764.79、754.52 | +15.72 | 0/68、0/69、17/69、0/69、0/71 |
| B | 66（0） | 130 / 278 | 93.93 | 0.20 | — | — | — |
| C | 66（0） | 130 / 278 | 93.61 | 0.20 | 757.23、873.53、882.64、749.65、899.46 | +142.23 | 0/78、0/78、0/76、0/74、0/75 |
| D | 66（0） | 130 / 278 | 93.12 | 0.00 | 761.71、733.59、829.08、753.23、837.89 | +76.18 | 0/76、0/76、0/77、0/76、0/75 |
| E | 66（0） | 130 / 278 | 92.33 | 0.07 | — | — | — |
| 旧包 F | 66（0） | 130 / 300 | 104.72 | 0.10 | 771.66、736.82、851.32、777.43、764.01 | +79.66 | 0/77、0/76、0/76、0/75、0/76 |

A–E 每组均有 22/24 次首屏缓存命中，110 次命中全部在输入后的首次 Paint 显示目标正文，各组暖阶段 208 个行高条目、13 个上下文，历史 Markdown 均新增 264 次命中、0 次未命中。最终引擎 / Store / 挂载文档 / 脱离节点均为 1/1/1/0，草稿恢复、焦点和页面错误检查全部通过。每个命中窗口有 3 次局部样式更新，涉及 ≥900 元素的更新为 0。D、E 的 22 个命中窗口均未采到 `getBoundingClientRect` 直接调用者样本。

A 的输入 → Paint p95 在第 15 步。`ConversationVirtualList.tsx:105` 调用的 TanStack 在 `virtual-core/src/index.ts:942` 做首次滚动定位，实测栈落在 `virtual-core/dist/esm/index.js:153`。输入后 17.49 ms 开始计算 300 元素的样式，耗时 6.24 ms；23.74 ms 开始布局，耗时 3.83 ms。正文提交于 28.72 ms。`dock/DockRegions.tsx:80` 的帧回调内，53.25 ms 开始的 130 元素样式耗时 2.27 ms，随后布局 1.70 ms，58.56 ms 绘制。A 的全部 133 个 `getBoundingClientRect` 直接调用者样本均归于该 Dock 源位置。本次改动限于对话模块。

B–E 各阶段进程采样均未发现并发构建或测试。C 在 1.25 倍下的五轮最高值比首轮高 142.23 MiB，D 在 1.5 倍下高 76.18 MiB。C 第一、二轮峰值采样点的 Renderer 私有工作集分别为 231.6、381.6 MiB。D 和 E 实测切换锚点误差为 0、0.07292 px；B 和 C 均为 0.20 px。各次误差均低于原有 3 px 恢复断言，本次严格的「每次 0 px」和「五轮增量 0 MiB」未得到可重复验证。

同机对照 F 复用了旧版本已经验过散列的 `tmp/reflow-finish-symbols` 生产 Renderer、当前编译的桌面壳和 D/E 的 1.5 倍启动参数。独立 profile 的资源根目录指向旧 Renderer，Electron 文件 URL 及 trace 里的资源名与旧符号一致。五轮均未检出并发。旧包峰值增量为 +79.66 MiB，锚点误差为 0.10417 px；交付 D 分别为 +76.18 MiB 和 0 px。历史五轮的内存采样含并发。现有数据无法把峰值增量或所有非零锚点误差唯一归因于本次改动，也未重现「各次均为零」的绝对验收结果。

可比冷切基线下，F / D / E 的 `coldReadyMed` 分别为 518.35 / 518.80 / 528.05 ms。22 个命中窗口中的 Minimap 累计从 43.76 ms 降到 8.19 / 3.15 ms，最近源帧为 `ConversationMinimap.tsx:711` 的采样从 39.90 ms 降到 0 / 0.09 ms。点击到 Paint p95 从 28.35 ms 降到 27.45 / 26.46 ms，正文提交到 Paint p95 分别为 15.02 / 15.57 / 14.87 ms。跟底所需的 TanStack 首次滚动仍可见。

每组的完整分项和 p95 单步事件可以从工作树下 `tmp/native-minimap-final-{five,repeat,clean-five,dpr-five,dpr-repeat}/run-*/` 的 `report.json`、`processes.jsonl` 和 `renderer-switch.trace.json` 复算。运行 `python -X utf8 scripts/native-session-perf-summary.py <运行目录> --maps tmp/minimap-final-symbols/assets`。实验版对应 `tmp/native-virtual-window-*/` 和 `tmp/virtual-window-symbols/assets`，历史基线对应 `tmp/native-reflow-finish-*/`，同机旧包对应 `tmp/native-minimap-final-control/run-R1Ba7D/`，两者均用 `tmp/reflow-finish-symbols/assets` 解析。
