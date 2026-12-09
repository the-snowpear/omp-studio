# 对话切换性能升级记录

基线提交：`0b719490`。开发分支：`codex/session-switch-performance`。
阶段顺序固定为 P0 → P1a → P1b → P2；当前阶段的定向验证、交叉审查与生产门禁完成后才进入下一阶段。

## 环境与验证范围

- 在独立工作树实施，原工作区的 `todo.txt` 未作修改。Git 阶段提交作为恢复点。
- 新工作树的依赖与 `tmp/` 通过本机 junction 放到 D 盘；构建与测试使用 `.tools/build-cache/run.cjs`。
- vendor 固定为仓库声明的上游提交，使用既有 overlay/接缝补丁准备开发环境，没有修改 Runtime 实现或扩大驻留池。
- 项目环境无法解析 `playwright-core`。按任务明确允许的备用路线执行 Renderer 性能/资源回归与生产包检查；这些检查不能替代 Electron 原生 Paint p95、Long Task 占比、滚动误差或进程内存峰值测量。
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
