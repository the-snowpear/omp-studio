# 功能代码索引

何时打开：改某块产品功能、不知道入口时。不要整篇塞进 always-on 规则；从 [`AGENTS.md`](../AGENTS.md) 的路由表跳到对应节即可。

这是 **功能 → 文件** 的地图，不是架构愿景或设计说明书。协议形状以类型为准，不在这里复述。搬家后改这一份，不要在 `AGENTS.md` 复制表格。

路径约定：未写包前缀时，Renderer 路径相对 `apps/renderer/src/`，Desktop 路径相对 `apps/desktop/src/`，Host 路径相对 `packages/studio-host/src/`，overlay 路径相对 `omp-patch/overlay/packages/coding-agent/src/studio/`，契约 `contracts/*` 位于 `packages/studio-protocol/src/contracts/`。

当前上游固定为 [OMP 19.5.0](../docs/migrations/omp-19.5.0.md)，对应功能入口见下方各功能域。

## OMP 19.4.3 适配入口

此前固定正式标签 `v19.4.3`（`95ebe3e61da61c2d6e1bfaee8e95f604db5312f0`），最终 Runtime、逐项接缝结算和验证边界见 [19.4.3 迁移报告](../docs/migrations/omp-19.4.3.md)。

**暂不迁移（2026-11-27 用户确认）**：扩展 `ctx.ui.composer` 与 `ctx.ui.custom()`（含 `fullscreen` / `onHandle`）仍按 19.2.1 边界保留，不计为本轮已完成能力。

| 功能 | Runtime / Host / 契约 | Renderer / 预览 |
| --- | --- | --- |
| M1 止血与 M3 统一设置 | `settings-registry-protocol.ts`、`services/settings-registry-service.ts`；原生 `config/all-settings.ts`；`contracts/settings-registry.ts` | `SettingsPage.tsx`、`settings/registry/{SettingsRegistryPane,customControls,domainMapping,featureDefinitions,localeOverrides,optionLabels,settingsRegistryPreview}`；首进 `files`、全分组搜索与六类来源，预览快照按需载入 |
| 协议镜像、领域注册与职责拆分 | `scripts/sync-studio-protocol.mjs` → `generated/`；`workbench-protocol.ts` 与 `services/workbench-service.ts`；`host/{bootstrap,runtime-services,agent-adapters,task-adapters,approval-observer,worker-supervisor,session-recreate,eval-bridge}.ts`；Host `facade/{shared,runtime,runtime-events,runtime-diagnostics,history,models,workspace,evaluations}.ts` | `settings/catalog.ts`；四代版本化设置文件已收口，统一入口为 `settings/registry/` |
| RichText / Secrets 与 `$$IMG$$` | `services/{secrets-service,conversation-live-projector,session-transcript-service}.ts`；`contracts/{secrets,conversation}.ts` | `composer/{ChipComposer,richTextAdapter,SecretNamePopover}`、`composer/secretPaste.ts`、`settings/NamedSecretsPane.tsx`、`conversation/{UserMessageBody,markdown}.tsx`、`preview/secretsPreview.ts`；按原顺序扫描图文与引用，冷草稿按需加载上游纯检测器，命中秘密才准备目标会话 |
| Bash / Eval `ToolCommandDispatch` 变更 | 原生 `tools/bash.ts`、`eval/` 结构化 changes；投影保留父工具身份 | `conversation/{ToolBody,toolMeta,sessionDiff,TurnDiffCard,ChangesPanel}`；嵌套失败后保留已落盘 diff |
| 原生 ApprovalBroker 与并发工具 | `remote-extension-ui.ts`、`services/{interaction-port,pending-approvals}.ts`；原生 `tools/approval.ts`、`AgentTool.effect` / `earlierSettled` | `InteractionDeck.tsx`、`deck/{ApprovalCard,approvalContent}`、`conversation/BatchChain.tsx` |
| Browser Relay v2 与三类弹窗 | `services/{browser-observation-service,managed-browser-service,browser-tab-control}.ts`；`contracts/{browser-observation,managed-browser}.ts`；Desktop `managed-browser-relay.ts` | `browser/{BrowserPane,ManagedBrowserPane}.tsx`、`preview/browserPreview.ts`；JavaScript / 文件选择 / 下载 |
| Jinja2 模板 | `services/{runtime-catalog-service,model-system-templates-service}.ts`；原生 `config/prompt-templates.ts` | `capabilities/PromptTemplatesPane.tsx`、`models/ModelSystemTemplates.tsx` |
| `/schedule`、`/sampling`、Pin、`:fast`、`--preset` | `services/{scheduled-prompts-service,sampling-service,agent-model-service}.ts`；`contracts/{scheduled-prompts,sampling,session-options}.ts` | `composer/{ScheduledPromptsBar,AdvancedSampling,ComposerSpeedControl}.tsx`、`ComposerModelPicker.tsx`、`models/{AccountStatusPane,ModelPresetsPane}.tsx`；对应 preview |
| MCP Elicitation / 动态挂载与 Learned Skills | `services/{runtime-catalog-service,interaction-port,managed-skills-service}.ts`；`managed-skills-protocol.ts`；Host `omp-extensibility-adapter.ts` | `capabilities/{McpRuntimePane,McpMountForm}.tsx`、`deck/QueuedDeck.tsx`、`deck/FormSession.ts`、`SkillsDrawer.tsx`、`skills/runtimeSkills.ts` |
| 焦点子代理命令与 Peers | `agent-subcommands-protocol.ts`、`services/{agent-hub-service,runtime-view-service,workbench-service}.ts`；`contracts/{agents-jobs,runtime-views}.ts` | `agents/{useAgentViewFocus,AgentPeersPane}`、`conversation/SubagentConversationPane.tsx`、`hubPreview.ts` |
| Provider 引擎 / providerIcons / auth.encrypt | Host `omp-models-adapter.ts`、`models-yml.ts`、`model-config-yaml.ts`、`yaml-document.ts`；`packages/client-contract/src/provider-yaml-draft.ts`；`services/process-diagnostics-service.ts`；`contracts/process-diagnostics.ts` | `models/config/ProviderEngineFields.tsx`、`diagnostics/ProcessDiagnosticsPane.tsx`、`preview/diagnosticsPreview.ts` |
| WM / Size Bench 与 debug capture | `services/{benchmark-service,evaluation-workspace-service,process-diagnostics-service}.ts`；`diagnostics.debug.capture` | `evaluation/{EvaluationConfig,EvaluationWorkspace,EvaluationResults}.tsx`、进程诊断面板；对应 preview |
| GitLab Forge-Neutral 与 `workspace.move` | 原生 `utils/forge-cli.ts`、`internal-urls/forge-diff.ts`；`project-move-worker.ts`；Host `omp-workspace-adapter.ts` 与 `facade/workspace.ts` | `git/`、`conversation/ToolBody.tsx`、工作区移动入口；`packages/client-contract/src/operations.ts` |
| 26 Live Voices / `speech.cloud` / Copilot 积分 | `services/{live-audio-service,account-status-service,feature-settings-service}.ts`；`contracts/{live-audio,accounts}.ts` | `media/LiveAudioPane.tsx`、`models/AccountStatusPane.tsx`、统一设置的 `speech.cloud` |
| 工具拦截规则与内部 URL | 原生 `toolInterceptor` / 资源服务；`services/resource-service.ts` | `settings/ToolInterceptorRulesEditor.tsx`、`conversation/{ToolBody,SpillLink,markdown}`；`git://`、`session://`、`mr://` |
| Windows Daemon 启动宽限 | 接缝 `daemon/server.ts` 首个认证客户端前至少 15 秒；`test/studio-daemon-smoke.test.ts` 回归 | 无新设置；首次连接后恢复原有 idle grace |

开发验收入口：`apps/renderer/runtime-migration-harness.html`（`?surface=m3m4`、`?surface=m5`、`?surface=m6`，实现在 `test/runtime-migration-harness.tsx`、`test/M6MigrationHarness.tsx`）；旧版局部验收页 `upgrade1921-harness.html`、`form-18190-harness.html`、`features-18190-harness.html`（均不进入生产导航或打包入口）。

### 历史迁移记录（已归并至下方各功能域）

历史 OMP 版本的落地文件已按功能归并到下方各节；版本差异、阶段范围与验收证据见对应迁移报告：

| OMP 版本 | 迁移报告与补充文档 |
| --- | --- |
| 19.2.1 / 19.0.1 | [19.2.1](../docs/migrations/omp-19.2.1.md)、[19.0.1](../docs/migrations/omp-19.0.1.md) |
| 18.20.2 / 18.19.0 / 18.18.0 | [18.20.2](../docs/migrations/omp-18.20.2.md)（[前端交接](../docs/migrations/omp-18.20.2-frontend-handoff.md)、[前端复核](../docs/reviews/omp-18.20.2-frontend-fixes-2026-11-16.md)）、[18.19.0](../docs/migrations/omp-18.19.0.md)、[18.18.0](../docs/migrations/omp-18.18.0.md) |
| 18.13.2 / 18.12.6 / 18.10.4 | [18.13.2](../docs/migrations/omp-18.13.2.md)、[18.12.6](../docs/migrations/omp-18.12.6.md)、[18.10.4](../docs/migrations/omp-18.10.4.md) |
| 18.8.0 / 18.4.4 / 18.3.0 / 18.2.5 | [18.8.0](../docs/migrations/omp-18.8.0.md)、[18.4.4](../docs/migrations/omp-18.4.4.md)（[GUI 实施](../docs/migrations/omp-18.4.4-gui.md)）、[18.3.0](../docs/migrations/omp-18.3.0.md)、[18.2.5](../docs/migrations/omp-18.2.5.md) |

## 调用链

```
Renderer (apps/renderer)
  → @omp-studio/client (StudioClientImpl + reducer)
  → transport-desktop / preload `window.ompStudio`（或 transport-web）
  → apps/desktop ipc.ts
  → host-client-api facade.ts
      ├─ Host 自有：session catalog / archive / models.yml / skills 磁盘扫描 / git
      └─ Runtime Bridge：studio-host → overlay `packages/coding-agent/src/studio/**`
```

语义命令与 query 的权威名单：`packages/client-contract/src/operations.ts`。
Runtime `kind` 的权威名单：`packages/studio-protocol/src/contracts/commands.ts`。
Facade 组合入口：`packages/host-client-api/src/facade.ts`；领域分发为 `facade/{runtime,history,models,workspace,evaluations}.ts`，共享状态 `facade/shared.ts`，订阅与诊断 `facade/{runtime-events,runtime-diagnostics}.ts`。高频只读操作由 Renderer `workbenchRead.ts` 根据 `runtime.views.workbenchRead` 选择查询或兼容命令，Host 入口为 `facade/runtime.ts`。Runtime Workbench 分发在 overlay `workbench-protocol.ts` 与 `services/workbench-service.ts`，契约镜像由 `scripts/sync-studio-protocol.mjs` 生成。

## 包职责

| 包 | 职责 | 先读 |
| --- | --- | --- |
| `@omp-studio/studio-protocol` | Bridge / Host 帧、命令 kind、契约类型与少量唯一校验 | `packages/studio-protocol/src/index.ts` |
| `@omp-studio/client-contract` | Renderer 可见的 query / command / read model | `packages/client-contract/src/operations.ts` |
| `@omp-studio/client` | 客户端状态机、对话 reducer、收据选择器 | `packages/client/src/studio-client.ts` |
| `@omp-studio/host-client-api` | 产品 Facade：query / command → Host 或 Runtime | `packages/host-client-api/src/facade.ts`、`facade/{shared,runtime,runtime-events,runtime-diagnostics,history,models,workspace,evaluations}.ts` |
| `@omp-studio/studio-host` | Runtime 进程、Bridge、ledger、catalog、telemetry | `packages/studio-host/src/host-backend.ts` |
| `@omp-studio/transport-desktop` | Electron 固定 IPC 通道名与信封解析 | `packages/transport-desktop/src/channels.ts`、`ipc-envelope.ts` |
| `@omp-studio/transport-web` | Web UI / 局域网手机访问的 HTTP/WS 传输与客户端 | `packages/transport-web/src/web-transport.ts`、`browser-client.ts`、`server.ts` |
| `@omp-studio/runtime-installer` | 签名 Runtime / 应用负载安装、摘要核验与回滚 | `packages/runtime-installer/src/index.ts` |
| `@omp-studio/platform` | 跨平台端口与句柄抽象接口 | `packages/platform/src/index.ts`、`platform-port.ts` |
| `@omp-studio/platform-win32` | Windows 单实例锁、Job Object、私有 endpoint | `packages/platform-win32/src/index.ts` |
| `@omp-studio/platform-darwin` | macOS 平台端口、服务与私有 endpoint | `packages/platform-darwin/src/index.ts`、`darwin-platform-port.ts` |
| `@omp-studio/testkit` | 共享测试夹具、对话安全断言与 suite 工具（仅测试用） | `packages/testkit/src/index.ts`、`suite.ts` |
| `apps/desktop` | Electron 壳、Host 组装、Git / 终端 / 浏览器等本机能力 | `apps/desktop/src/host-composition.ts` |
| `apps/renderer` | Vite + React UI | `apps/renderer/src/App.tsx`、`main.tsx` |
| `omp-patch/overlay` | Studio 自有 Runtime 源码 | `omp-patch/overlay/packages/coding-agent/src/studio/` |

现行架构：[`docs/architecture.md`](../docs/architecture.md)。长文历史基线：[`BACKEND_FOUNDATION.md`](BACKEND_FOUNDATION.md)、[`FRONTEND_INTEGRATION.md`](FRONTEND_INTEGRATION.md)。补丁流程：[`omp-patch/README.md`](../omp-patch/README.md)。

## 检查门禁与架构约束

改工程底座（编译、测试、包结构）时看这里；日常改产品功能不用打开。

| 事 | 文件 | 说明 |
| --- | --- | --- |
| 联调与版本验收 | `apps/renderer/runtime-migration-harness.html?surface=195`、`src/test/{surface195Harness,runtime-migration-harness}.tsx`、`packages/testkit/src/browser.ts` | 受控客户端、`preview=1`、`marks=off` 和 `runtime=old`。见 [19.5.0 迁移报告](../docs/migrations/omp-19.5.0.md) |
| 一次检查跑什么 | `scripts/check.mjs` | 静态规则并行完成后编译；组 `arch` / `selects` / `motion` / `types` / `packages` / `renderer` / `production`；支持 `--fast`、`--only <组\|包>`、`--all`、`--production` |
| 核心回归名单 | `scripts/core-suites.mjs` | `check.mjs`、`test-core.mjs`、CI 共用一份，改名单只改这里 |
| 分层与 Electron 边界 | `scripts/architecture.test.mjs` | 依赖无环与方向白名单、electron 只在 desktop、react 只在 renderer、renderer 不碰 Node、Host 不 import testkit、预览开关唯一、contracts 不长重复校验器、不写输出校验器；禁止相对导入 vendor TS、禁止新增 Runtime 版本命名文件、冻结上游到 Studio 反向导入 |
| 选择器规则 | `scripts/check-renderer-selects.mjs` | 普通单选必须用 `AppSelect`，例外在文件内 `allowed` 表 |
| 动效规则 | `scripts/check-renderer-motion.mjs` | 组件 CSS 不写字面时长 / 裸曲线 / `transition: all` / 自建 reduced-motion；`@keyframes` 不重复不闲置；`motion.ts` 数值与 `tokens.css` 一致；直接查系统偏好限 `REDUCED_QUERY_OWNERS` |
| 增量编译 | `tsconfig.base.json`（`incremental`） | 缓存落各包 `dist/.tsbuildinfo`；`tsc -p` 单包热编译约 2 秒 |
| 发布 Runtime 复用 / 远程构建 | `.github/scripts/find-runtime.sh`、`.github/workflows/{runtime-artifacts,runtime-platform,release,release-platform,remote-environments}.yml`、`scripts/release-plan.mjs`；`package.json` 的 `build:remote` | 各平台独立准备签名 Runtime，桌面与 SSH 共用并立即打包；完整 Runtime 命中后在 Linux 搬运，不占目标平台 runner |
| 发布下载 / 原生编译缓存 | `.github/actions/cache-{release-downloads,desktop-native,runtime-build}/action.yml`、`.github/actions/setup-native-build/action.yml`；`scripts/{native-artifact,find-native-artifact,release-cache,prune-build-cache,prune-release-caches,warm-release-tools,warm-desktop-native}.mjs`；`.github/workflows/release-cache.yml` | Linux 交叉编译 Studio 补丁后的 Rust 并按输入复用 `.node`；仅 main 写共享缓存，四桌面目标预热 Electron/node-pty；见 `docs/releasing.md` |
| 沙箱 preload 构建回归 | `scripts/preload-bundle.mjs`、`scripts/preload-bundle.test.mjs`；`apps/desktop/src/ipc-validation.ts` | 禁止 bundle 外部加载 Node / Host 模块；production 检查执行 bundle 并验证桌面桥接挂载 |
| 无付费调用 Electron E2E | `scripts/full-gui-e2e.mjs` | 隔离配置与工作区；签名握手、真实读取、预览操作、CDP 中文组合输入；证据输出 `outputs/full-gui-e2e/` |
| 发布前审查 / 历史防坑 | `docs/release-review.md`、`docs/releasing.md`；记录 `docs/reviews/*-release-review.md` | 发布审查必读：workspace 锁文件升版、Runtime 能力哈希与 `studio.N` 同步、沙箱 preload 与 `0755` 执行位、预热错峰推 Tag 与原位重试 |

> 命令与用法以 [`AGENTS.md`](../AGENTS.md) 的「验证」一节为准，这里只放文件落点。

## 工作台壳

| 功能 | 入口 | 说明 |
| --- | --- | --- |
| 纯对话一级分区、草稿与项目分叉 | `sidebar/{AppSidebar,SidebarDockCards,expandMemory}`、`composer/DraftModeRegion`、`conversationWorkspace/{model,store,Workspace,Header,Tabs}`、`workbench/{AppShell,chatSession,ContinueChatDialog}`、`dock/{model,store}` | 本机 Chat 与「项目与对话」同级。历史目录读取见 Host `session-header-prefix.ts`、`session-catalog.ts`，冷恢复和工作树归属见 Desktop `session-commands.ts`、`host-composition.ts`。[Chat 模式方案](chat-mode-plan.md) |
| 无限画布 / Canvas 项目 | Renderer `canvas/`（`jobs.ts`、`useCanvasJobs.ts`）、`preview/canvasPreview.ts`、`MediaPage.tsx`；Host `canvas-projects.ts`、`workspace-registry.ts`；Desktop `host-factory.ts`、`host-composition.ts`；`contracts/canvas.ts` | 使用隐藏 managed workspace 与专用会话；节点引用产物库，保存结果后释放已完成媒体任务。说明见 [无限画布](../docs/canvas.md) |
| 光效（关／柔和／标准／绚丽） | `styles/light.css`、`lux/{lightLevel,activity}.ts`、`lux/{LuxOrbit,LuxAmbient,LuxSpotlight}.tsx`、`settings/LocalSettings.tsx`、`perf/tiers.css`；定调页 `apps/renderer/light-lab.html`（源码 `lightLab/main.tsx`） | `data-light` 写在 `<html>`，只叠加光不改底样式；L2 起移除，L1 静止，高对比/有壁纸关闭环境光 |
| 窗口配色与焦点 | `dock/{windowTint.ts,WindowFrame.tsx,interaction/LiveDragCarrier.ts,dock.css}`、`conversationWorkspace/{Header,Tabs,Workspace}.tsx`、`conversationWorkspace/{drag.ts,workspace.css}` | 对话按打开顺序取色、工具按类型取色；标题栏、浮窗标签与拖动预览共用色调，深浅主题与真实/预览一致 |
| 首窗、启动画面与挂载 | Desktop `composition.ts`、`deferred-transport.ts`；Renderer `apps/renderer/index.html`、`apps/renderer/public/boot-guard.js`、`{desktop-entry.ts,bootSplash.ts,bootSplash.css,main.tsx,App.tsx}` | 窗口与 Host 并行启动；活动工作台提交首屏后撤下启动画面，浮窗与嵌入页跳过；缺桥显示 `Unavailable` |
| 启动与安装进度 | Desktop `startup-progress{,-shared,-ipc}.ts`、`runtime-startup.ts`、`runtime-install.ts`、`update-coordinator.ts`、`web/{client,daemon}.ts`；`packages/runtime-installer/src/{installer,signed-artifact,file-digests}.ts`；Renderer `startupProgress.ts`、`startupSplash.ts`、`startupPresentation.ts`、`StartupProgressNotice.tsx`、`preview/startupPreview.ts` | 启动页与主窗标题栏共用内嵌和独立 Host 的真实阶段和大文件校验进度，工作台可以先于 Runtime 就绪 |
| 壳布局、侧栏、底栏、路由 | `App.tsx`、`SecondaryPage.tsx`、`workbench/{AppShell,WorkbenchCanvas,AppTopbar,BottomPanelChrome}.tsx`、`workbench/sessionActions.ts`、`sidebar/{AppSidebar,WorkspaceTree}.tsx`、`conversationWorkspace/{PersistentWorkbenchShell,SessionSurface}.tsx`、`DeferredPanel.tsx`、`secondaryPanels.ts`、`conversationWorkspace/{projectReads,secondaryOwner}.ts`、`pageIntents.ts`、`shellModelLoader.ts`、`history/useSessionRename.ts`、`git/useWorkbenchBranches.ts`、`files/useWorkspaceFileActions.ts` | 首页、历史、统计与重面板按首次可见懒加载；二级页头由 `SecondaryPage` 持有，见[二级页性能验收](secondary-pages-perf-results.md)；草稿、共享读取与稳定 Dock 宿主由独立服务持有 |
| 动效体系 | `styles/tokens.css`（Motion 段）、`styles/motion.css`、`motion.ts`、`pageTransition.ts`、`themeTransition.ts` | 纵深竖向、同级横向、离场短一档；减弱动效统一收口到 `data-perf-tier~="L1"`，`perf/tiers.css` 仅保留 L2/L3 少画规则 |
| 顶栏读数动效 | `RollingText.tsx`、`telemetry/useHeldThroughGap.ts`、`styles/motion.css`（Readouts 段）、`workbench/AppTopbar.tsx`、`preview/surfaces.tsx`、`workbench/SessionCapabilitiesBar.tsx` | 数字按位滚动、宽度与进度环同钟（slower · ease-emphasis）；Compact / 取消为同一按钮两面；换会话空档读数停在旧值上，不闪「—」 |
| 对话消息出场 / 气泡飞行 / 流式落墨 | `conversation/{messageMotion.tsx,messageMotion.css,streamingInk.ts}`、`conversation/ConvoTranscript.tsx`、`conversation/ConversationItemView.tsx`、`conversation/useConversationScroll.ts`、`workbench/WorkbenchCanvas.tsx`（`armComposerLaunch`） | 只有新到达的行播入场（登记表按行列表判定，虚拟列表重挂载不重播）；用户消息从输入框经 WAAPI 幽灵飞到气泡位；回复头像弹入、正文逐字落墨；活动行折叠离场；验收 `apps/renderer/message-motion-harness.html` |
| 独立页面与工作台显隐 | `conversationWorkspace/{Workspace,Context}.tsx`、`conversationWorkspace/pageMotion.ts`、`conversationWorkspace/workspace.css`、`workbench/AppShell.tsx`、`App.css` | 独立页保留全局导航，工作台共享栏与外置工具宿主同钟退场；返回复用原宿主、草稿与布局 |
| 可折叠主导航 / 头像交接 / 更新入口 | `NavRail.tsx`、`useIdentityFlight.tsx`、`SidebarFooter.tsx`、`motion.ts`、`workbench/AppShell.tsx`、`sidebar/AppSidebar.tsx`、`styles/sidebar.css`、`HomePage.tsx`、`icons.tsx` | 左侧 56px icon rail 与顶部标签同步；收起时头像与 OMP 状态经 `useIdentityFlight` 幽灵动画交接到 `.sb-footer`；展开/折回期间逐帧 `dock.hosts.flush()`，幽灵与卸载走 WAAPI 不进 React state |
| 模块化停靠 / 布局预设 | `dock/{types,model,store,hosts,gestures,interaction/SpatialHitIndex,cardDrag,leftCards,railClip,toolGroups}.ts`、`dock/{DockContext,PanelRegistration,panelMeters,panelChrome,DockRegions,DockLauncher,DockMenus,DockSettings}.tsx`、`dock/launcher.css`、`panels/registry.ts` | 左栏卡片、右栏/底栏标签组、浮窗与 `DockFullscreen` 全屏；支持多实例面板（`agent-detail:`、`browser-page:`、`file-view:`）、分类工具菜单、稳定宿主拖动预览与布局撤销；见 `docs/workbench-docking.md`；浏览器多实例回归见 `dock/browserPages.test.ts` |
| 工具正文宽版布局 | `layout/useWideLayout.ts`；Changes `conversation/ChangesPanel.tsx`、子 Agent `agents/AgentDetailPanel.tsx`、Agents `agents/AgentRosterPanel.tsx`、Git `git/{GitWorkbench,GitCommitGraph,GitDiffResizer}.tsx` + `git/github.css`、BTW `btw/BtwPanel.tsx` + `styles/btw.css`、Environment `environment/EnvironmentCard.tsx`、Context `conversation/ContextCard.tsx`、Token 计数 `usage/TokenCounterPane.tsx`；容器查询 `styles/sidebar.css`、`git/gitQuickCard.css`、`styles/workbench.css` | 按正文自身宽度（ResizeObserver + 24px 回差）切换宽版；窄版 DOM 与样式不变，跨阈值不重挂 |
| 主对话拖出 / 统一窗口 / 混合吸附 | `conversationWorkspace/{Workspace,WorkspaceEmpty,Context,Header,Tabs}.tsx`、`conversationWorkspace/{model,store,client,drag,hosts}.ts`、`conversationWorkspace/workspaceEmpty.css`；`dock/{WindowFrame,SnapLayout,NativeFloat,DockMenus}.tsx`、`dock/{windows,snap,interaction/SpatialHitIndex,pointerDrag,windowDrag,windowOrder,workbenchGeometry}.ts`、`layout/useCompactTopbar.ts`、`workbench/AppShell.tsx` | `WorkbenchWindows` 唯一持有对话与工具窗口几何、分区与恢复位置，Dock 只读投影；支持递归分割树、六种模板、角落拆分、主区空态窗口标签栏与 v4 布局迁移；真实/预览隔离 |
| 窗口吸附热区 / 拖动容错 | `dock/snap.ts`、`dock/{windows,gestures,pointerDrag}.ts`、`conversationWorkspace/drag.ts`、`dock/interaction/{SpatialHitIndex,LiveDragCarrier}.ts` | 24px 侧边、20px 顶边、72px 四角、右侧工具轨外沿 16px、18px 退出缓冲；首次角落吸附保留对侧全高，Ctrl/Command 暂停吸附，浮窗正文遮挡下层落点，标题栏或标签条合并，编辑区低速或停留后接收胶囊 |
| 最小化胶囊拖动 | `dock/MinimizedCapsule.tsx`、`dock/{pointerDrag.ts,dock.css}`、`dock/DockRegions.tsx`、`conversationWorkspace/Workspace.tsx` | 对话、工具与 Pin 胶囊支持 6px 阈值自由拖动（点击恢复、Esc 取消）；运行期按窗口身份记忆，布局锁定时禁拖 |
| 对话停靠到工具区域 | `dock/{conversationPanels,types,store}.ts`、`dock/{DockContext,DockRegions}.tsx`、`conversationWorkspace/{Workspace.tsx,store.ts,drag.ts}` | `conversation:` 面板借用同一正文宿主停靠到右栏/底栏/左栏/工具浮窗；几何仍归 `WorkbenchWindows`，禁止嵌套到自身工具列 |
| 浮窗 Pin / 独立系统窗口 | Renderer `dock/{pins,store}.ts`、`dock/{SurfaceContext,NativeFloat,DockRegions,DockMenus}.tsx`；Desktop `floating-windows.ts`、`floating-windows-shared.ts`、`chrome-api.ts`、`main.ts` | 五档 pin、工作区/应用共享组、跨文档稳定宿主；仅桌面独立窗口；验收入口 `apps/renderer/pin-harness.html` 与 `scripts/pin-window-smoke.cjs` |
| 通用结构化编辑器 | `structured-editor/{StructuredEditor.tsx,extensions.ts,parse.ts,theme.ts,structured-editor.css,index.ts}` | 基于 CodeMirror 的折叠/语法/格式转换编辑器，供 `FileTextEditor`、`ModelConfigPage`、`CapabilityEditor`、`AnnotationSourceView`、`planDocument`、`SubagentsPanel` 复用 |
| 会话行 ⋯ 菜单 / 行右键 | `workbench/menus.tsx`（`ThreadRowMenu` / `ThreadActionMenuItems`）、`workbench/AppShell.tsx`（`runThreadRowAction`） | 与顶栏「对话选项」同款七项；非当前会话先 `openHistoryEntry` 再执行；预览行禁用，草稿行保留原生右键 |
| 悬停 tip / 状态胶囊 / 通用下拉 | `TipHost.tsx`、`workspaces/StatusBits.tsx`（`StatePill`、`Callout`）、`AppSelect.tsx`、`styles/components.css` | `[data-tip]` 门户气泡替代原生 `title`；Runtime 面板共用 `ready/idle/warn/blocked/active` 状态词汇；普通单选统一用 `AppSelect`（`npm run check:selects` 守护） |
| 首页与操作者身份 / 头像 | `HomePage.tsx`、`settings/operatorProfile.ts`、`settings/avatarCrop.ts`、`settings/AvatarCropDialog.tsx`；Desktop `chrome-profile.ts` | `projects.list` / `history.list` / `usage.get`（快照读取）；头像圆形裁切写入 `%APPDATA%\omp-studio\profile\`（覆盖保存，卸载删除） |
| 历史 / 项目会话缓存 | `HistoryPage.tsx`、`sidebar/useProjectHistories.ts`、`sidebar/provisionalThread.ts`、`composer/draftStore.ts`；Host `session-catalog.ts` | `history.list` 按 `(targetId, workspaceId)` 独立展开、分页与刷新，`sidebar/TargetProjectHistory.tsx` 支持离线原位重连与跨主机恢复；空白元数据 JSONL 不入历史；草稿与过渡行由正式 `sessionId` 接管，归档后防复活；删除走 `session.delete` |
| 命令面板 / 本地偏好 / 对话宽度 | `CommandPalette.tsx`、`commandPaletteCatalog.ts`、`settings/appSettings.ts`、`sidebar/expandMemory.ts`、`settings/{ConversationWidthSettings,ConversationWidthContext}.tsx`、`layout/{useReadingColumn,useWorkbenchLayout,workbenchLayout}.ts`、`conversation/conversationReflow.ts` | 纯 Renderer 记忆，不进 Host；阅读宽度支持标准/宽松/填满/自定义及矮视口 `compact`/`tight` 压缩；说明见 `docs/conversation-width.md` |
| 工作台使用教程 / 启动提示 | `onboarding/{OnboardingHost,OnboardingTour,scenes}.tsx`、`onboarding/{timelines.ts,onboardingState.ts,onboarding.css}`、`StartupNotice.tsx`、`settings/startupNotice.ts`；Desktop `app-menu-shared.ts`、`platform/app-menu.ts` | 首次进入自动弹出 8 步无文字画布教程（完成写 `omp.onboarding.completed`，帮助菜单可重开）；启动提示「不再提醒」只写 localStorage |
| 预览开关与 Fixture 壳 | `preview/{mode.ts,PreviewContext.tsx,fixtures.ts,surfaces.tsx,btwPreview.ts,conversationFixtures.ts,conversationScenarios.ts,ContentGallerySamples.tsx,changeDiffsPreview.ts,nativeToolGallery.ts}`、`apps/renderer/preview-app-harness.html` | `PREVIEW_MODE_SWITCH_ENABLED` 唯一开关；新读表面必须同时接真实与预览，`?marks=off` 隐藏演示标记；内容图鉴（t15）覆盖全部工具/GFM/流式/GLB 样例 |

模块内部分工：模型配置草稿/发现/控件位于 `models/config/`，认证与思考选项位于 `models/config/modelOptions.ts`，模型页演示入口为 `preview/modelPage.ts`；Agent Hub 投影/能力/导航/卡片/详情位于 `agents/hub/`；桌面网页活动节流位于 `apps/desktop/src/managed-browser-activity.ts`（30 秒闲置宽限）。

## 对话与 Composer

输入框弹窗共用三处实现。补全、命令参数和秘密命名使用 `styles/workbench.css` 中的 `.cm-mention` 外框，候选列表使用 `composer/CompletionList.tsx`。工具栏菜单和输入历史等浮层通过 `composer/useComposerPopover.ts` 定位。长文本、图片和输入确认由 `composer/ComposerDialog.tsx` 统一处理遮罩、焦点和键盘操作。

| 功能 | 入口 | 命令 / query 与边界 |
| --- | --- | --- |
| 多图发送 / 图片大小提示 | `composer/{promptImages,importAttachment}.ts`、`workbench/WorkbenchCanvas.tsx`；Runtime `services/staged-prompt-images.ts`、`bridge-dispatcher.ts` | 小图随消息发送，大图经 `composer.image.stage` 分块暂存，执行命令时按原顺序取回。磁盘文件仍走路径引用。 |
| Chat 类型切换、系统提示词与跨会话引用 | `conversation/ConversationEmpty.tsx`、`workbench/{WorkbenchCanvas,draftSession}`、`composer/{ChatSystemPromptControl,draftStore,sessionReference,SessionReferences}`、`preview/{fixtures,conversationFixtures}` | `session.create`、`history.locate`、`session.transcript.readPage` |
| 对话窗 / 加载 / Store | `conversation/{ConversationPane.tsx,conversationSource.ts,conversationStore.ts,conversationEngine.ts,useConversation.ts}`、`packages/client/src/reducer.ts` | `conversation.open` 先订阅后打开，target watermark 去重；Store 限 2,000 items / 24 MiB（live block 256 KiB、tool output 64 KiB），`reducer.ts` 只推进 cursor 不存正文 |
| 会话能力与旧端降级 | `client/{runtimeCapabilities,Runtime195Context}`、`workbench/{SessionCapabilitiesBar,Runtime195Surfaces}`、`preview/runtime195Preview.ts` | `composer.mentions.read`、`snapshot.sessionCapabilities`、`@int:` 与 `@mcp:` |
| 草稿开头指令、正文菜单与高亮 | `composer/{ChipComposer,useSlashMenu,slashDraft,CommandArguments,CommandMenu,commands,executeSlash,slashMenu.css}`、`workbench/WorkbenchCanvas.tsx` | 正文需显式选中才执行。作为正文发送经 `conversation.submit` → `turn.submit` v2 的 `literal` 标记，Host 队列和草稿恢复保留原意 |
| 会话秘密与循环 | `composer/{editorDom,InputPreferences}`、`settings/SessionSecretsList.tsx` | `secrets.session.list/remove`、`loop.draftHold` |
| 输入框原生 Bash 与 Python | `composer/{inputMode.ts,ChipComposer.tsx}`、`workbench/WorkbenchCanvas.tsx`、`contracts/{commands,conversation}.ts`、Host `session-archive-reader.ts` | `session.execute` → `bridge-dispatcher.ts` 确认目标、调用 AgentSession；`services/session-transcript-service.ts` 投影结果，`!!` / `$$` 排除模型上下文 |
| Tangent、后台作业与命令链 | `tan/{TanCard,TanPanel,TanDockInstances,useTanActions}`、`conversation/{ConversationBackgroundJobStrip,JobInspector,WorkTapeDetailsView,SpillLink}`、`backgroundTasks/BackgroundTasksDock.tsx`、`capabilities/ResourcesPane.tsx` | `tan.start/list/get/followUp/abort`、`tan.changed`。`state-projector.ts` 与 `services/{job-output,job-service,job-inspect,resource-service}.ts` 负责 `&` 作业的摘要、`jobs.inspect` 与 `proc://`。摘要与详情共用任务源和作业代次 |
| 流式 Ask、图片与步骤耗时 | `conversation/{conversationStore,conversationViewModel,ToolBody,ConversationItemView,toolMeta}`、`deck/{AskCard,AskImages}` | `conversation.tool.updated`、`stepSummary`、`turnLatency`。原生表单按 `answers[].name` 关联 `notes` 后回显 |
| 表格自动绘图 | `apps/renderer/vendor-auto-graph.ts`、`graphics/{vendor-primitives.d.ts,native-table-chart.ts,native-figures.test.ts}` | 上游推断日历、记分卡、矩形树、散点、桑基图，沿用 SVG 边界 |
| 通用标注 | `annotations/{Annotations,AnnotationDialog,AnnotationSourceView}.tsx`、`preview/annotationsPreview.ts`；Runtime `services/annotation-service.ts` | Dock `annotations` 面板；`annotations.capture/prepare`、`artifacts.saveText/text.read`；支持行/选区/全文批注、草稿恢复并只插入主 Composer |
| Mermaid 图表浮窗 | `diagrams/{MermaidFigure,DiagramViewer,DiagramDockInstances}.tsx`、`diagrams/diagramWindows.ts`、`conversation/{LazyMermaid,markdown}.tsx`、`preview/mermaidPreview.ts` | 展开为独立 Dock 实例（缩放/平移/源码切换），布局只存源码，SVG 为瞬时资源；验收 `apps/renderer/diagram-harness.html` |
| Advisor 审阅意见 | `conversation/{conversationViewModel.ts,ConversationItemView.tsx,ConvoTranscript.tsx}`；Runtime `services/{conversation-visibility,conversation-sanitizer,conversation-live-projector,session-transcript-service}.ts`；Host `session-archive-reader.ts` | 投影原生 Advisor 消息为时间线卡片；多条按原消息折叠、含 blocker 默认展开，展开态随会话保留 |
| 对话回退 / 代码恢复 / 撤销 | `conversation/{RewindDialog,useConversationTreeActions,ConversationActionNotice}.tsx`、`conversation/userMessageRestore.ts`、`workbench/WorkbenchCanvas.tsx`；Runtime `services/{rewind-service,tree-service}.ts`、原生 `session/session-manager.ts` | `session.rewind.preview`（瞬时）→ `session.rewind.execute` → `session.rewind.undo`；用户消息回退撤回当前路径的后续回合，重发不留旧分支，保留其他路径与已产生的用量。分叉图选点仍走历史导航。基于原生 ChangeJournal，写前冲突保留外部编辑，最多保留 10 次撤销；验收 `apps/renderer/rewind-fork-harness.html`，回归测试见 `conversation/RewindFork.test.tsx` |
| 非破坏性分叉 / Secret 内存交接 | `conversation/{ForkDialog,useConversationTreeActions,ConversationItemView}.tsx`、`conversation/userMessageThumbs.ts`、`composer/draftStore.ts`；Runtime `services/{fork-service,fork-grants-service,secrets-service}.ts`、`bridge-server.ts`；Host `bridge-client.ts`、`runtime-session-controller.ts`；Desktop `session-commands.ts`、`runtime-session.ts` | `session.fork` 支持用户消息前 / 助手回复后 / head 三模式，不打断原流式会话；`studio.forkGrants` 经认证私有帧一次性交接已授权 Secret（最多 32 份 / 256 KiB / 60s，不落盘） |
| 内联分支导航 / 根分支条 | `conversation/{BranchNavPill,ConvoTranscript,ConversationPane}.tsx`、`conversation/{conversationViewModel,conversationStore}.ts`；Runtime `services/session-transcript-service.ts`；Host `session-archive-reader.ts` | `< 1 / 2 >` 走 `session.tree.navigate` 切兄弟子树内容叶，永不改工作区文件，持久化 `activeLeafId` 并重置 projector / replay |
| 用户消息胶囊 / 缩略图 / 客户端上下文 | `conversation/{UserMessageBody.tsx,userMessageThumbs.ts,userMessageRestore.ts}`、`composer/{serialize,richTextAdapter}.ts`、`conversationWorkspace/{client,projectReads}.ts`；Host `shared-environment-reads.ts`；`packages/client-contract/src/index.ts`、`packages/client/src/studio-client.ts`；Desktop `host-composition.ts`、`ipc.ts`、`remote/{transport,wire,server}.ts` | RichText 保真复制；缩略图存 IndexedDB `omp-studio-ui/user-message-thumbs`；每场对话独立 bootstrap 与订阅，草稿复用按工作区/语言隔离的有界 Host 缓存 |
| 正文 Markdown / 流式渲染 | `conversation/{markdown.tsx,markdownSource.tsx,markdownHistory.ts,markdownBlocks.ts,magicKeywordMarkdown.tsx}` | 不可变块复用有界 HAST（256 项 / 8 MiB）；流式拆 `frozen` 前缀 + `pending` 尾部，未闭合代码围栏直接走安全 `<pre><code>`，生产由 lowlight Worker 异步着色，Mermaid 流式降级收尾后串行渲染 |
| 渲染节流 / 时间线虚拟化 / 切换稳态 | `conversation/{conversationStore.ts,toolOutputTail.ts,conversationViewModel.ts,conversationEngine.ts,subagentConversationEngine.ts,ConversationVirtualList.tsx,ConvoTranscript.tsx,rowHeightCache.ts,useConversation.ts,conversationSwitchPhase.ts}` | RAF 合并增量、工具事件按行标脏；`@tanstack/react-virtual` 动态测高（挂载上限 120、未测先挂尾 20 行、行高缓存 8192）；会话切换 `leaving` 保旧 DOM、`settling` 隐身测两帧再淡入 |
| 活动行 / 暂停恢复 / 瞬时提示 | `conversation/{ActivityLine,ActivityGlyph}.tsx`、`conversation/{activityStatus,activityGlyphDrawing,emptyRecents,welcomeGate,transientStatusNotice}.ts`、`conversation/ConversationEmpty.tsx` | `runtime.pause` / `runtime.resume` / `core.abort`；瞬时状态 toast 与持久诊断分离 |
| 工具卡片 / Shell 回放 / 作业检视 | `conversation/{ToolBody,BatchChain,ShellView,JobInspector,JobWidget,PtyWaitNotice,ActionsSteps,textChunks,useToolCardFollowScroll}.tsx`、`conversation/{toolMeta,bashDisplay,outputStreams,jobActionsModel,jobTree}.ts`、`highlight/toolCodeHighlight.tsx`、`explorer-types.ts`、`preview/runtimeViewsPreview.ts`；Runtime `services/{runtime-view-service,job-inspect,job-service}.ts`、`state-projector.ts`；原生 `tools/bash-interactive.ts`；`contracts/{runtime-views,shell-view,job-actions}.ts` | 复用双轴文件图标与异步批量语法高亮；Think / `omp://` / Web / Goal 渲染 Markdown；长输出按 64 行 `content-visibility: auto` 分块；多输出流、PTY 等待提醒与历史 Shell 单份回放（`shell.view.release` 释放）；`streamingFrameCost.test.tsx` 守帧成本 |
| 会话变更 / 滚动 / 小地图 | `conversation/{SessionChanges,ChangesPanel,TurnDiffCard,ChangesDockMeter,ConversationMinimap}.tsx`、`conversation/{sessionDiff,useConversationScroll}.ts` | `sessionDiff` 从工具结果重建可审核 hunks；唯一 ResizeObserver 负责跟底，手势上滚即脱离；左侧小地图批量测量并限频 700ms |
| 子代理对话 / 悬停预览 / 名册与详情 | `conversation/{subagentConversationEngine.ts,useSubagentConversation.ts,SubagentConversationPane.tsx,conversationReveal.ts,SubagentHoverContext.ts,SubagentHoverPreview.tsx,subagentHoverPreview.css,subagentViewState.ts,SubagentMetrics.tsx}`、`agents/{AgentRosterPanel.tsx,AgentRosterMeter.tsx,agentPresentation.ts,AgentDetailPanel.tsx,AgentAvatar.tsx,agents.css}`、`preview/subagentConversation.ts` | live 走 `conversation.open` `{parentSessionId, agentId}`，历史走 `session.transcript.readPage`；300ms 悬停只读浮层复用完整 `ConvoTranscript` 并按可见期登记租约；多实例子对话隔离草稿、队列与锚点 |
| Agent 指挥台（Swarm Deck）与测试面板 | `agents/deck/{AgentsDock,AgentDeck,PulseHeader,FormationView,TimelineView,TimeScrubber,OrbitView,CommsView,AgentInspector,AgentSigil}.tsx`、`agents/deck/{swarmScope,deckActions,deckModel,sigil,orbitLayout,timelineModel,swarmRecorder,deckState,motionKit,comms}.ts`、`agents/deck/{deck.css,sigil.css}`、`AgentTestsPane.tsx`、`agentTestRuns.ts`、`preview/agentDeckPreview.ts`；Runtime `services/agent-messages-service.ts` | 只读快照 + 运行期 `swarmRecorder` 采样；`CommsView` 经瞬时 `agent.messages.list` 汇总 `irc:incoming`；Hub「指挥台」嵌入复用；验收 `apps/renderer/agent-deck-harness.html` |
| 对话提交、下一条消息设置与后台队列 | `composer/{editorFocus,turnSettings,outbox,OutboxTray}`、`workbench/WorkbenchCanvas.tsx`、`apps/desktop/src/conversation-coordinator.ts`、`packages/client/src/prompt-images.ts` | `conversation.submit`、`conversation.outbox.get/control/changed`、`conversation.image.stage` → Host 独立上下文 → Runtime `turn.submit`。入口见 `bridge-dispatcher.ts`、`services/{mode-control-service,model-control-service}.ts` |
| Chip Composer / 草稿持久化 / 拖入胶囊 | `composer/{ChipComposer.tsx,useComposerDraft.ts,draftStore.ts,draftPersistence.ts,draftSanitize.ts,composerDrop.ts,capsuleGhost.ts,capsuleDrag.ts,richPaste.ts}`、`files/{fileDrag.ts,fileCapsule.ts,ImagePane.tsx}`、`dock/{gestures,windowDrag}.ts`、`workbench/draftSession.ts` | Enter `conversation.submit`、Ctrl+Enter `core.followUp`、纠偏 `core.steer`；IndexedDB `omp-studio-drafts` 分离 records/blobs（300ms 刷新 + pagehide 急救槽），剥离临时秘密；支持侧栏/窗口/文件拖入成胶囊与跨输入框拖出开窗 |
| 会话引用 / 播放续行 / 图片批注与预览 | `composer/{SessionReferences,SessionReferenceDialog,ImageAnnotatorModal,ImagePreview}.tsx`、`composer/{sessionUri,sessionReference,insertComposerDoc,imageAnnotation,dispatch}.ts`；Desktop `chrome-image.ts`；Runtime `services/session-control-service.ts`、`state-projector.ts` | `@` / 粘贴 ID / `session://` 共用胶囊；上轮异常中断且空输入时显示播放键走 `core.continue`（旧 Runtime 降级 `turn.retry`）；图片批注保持 `[图N]` 身份仅替换选定字节 |
| Slash / @ 提及 / 历史 / 长文本导入 / 确认 | `composer/{commands.ts,CommandMenu.tsx,mentions.ts,mentionScopes.ts,agentAddress.ts,MentionMenu.tsx,ComposerRecipient.tsx,PromptHistory.tsx,InputPreferences.tsx,useInputConfirmation.tsx,LargePasteMenu.tsx,PasteChipPreview.tsx,importAttachment.ts}`、`preview/promptHistoryPreview.ts`；Host `input-preferences.ts`；Runtime `services/{composer-mentions-service,composer-attachment-service,prompt-history-service}.ts`、`prompt-history-protocol.ts`、`contracts/prompt-history.ts` | `/clear` → `session.clearContext`、`/drop` → `session.drop`；`composer.mentions.read` 接原生 UnifiedMentionEngine；长文本/媒体经 `composer.attachment.import` 分块写入；输入历史与偏好冷/热态均可用 |
| 项目对话的 @ 菜单与分类搜索 | `workbench/WorkbenchCanvas.tsx`、`composer/{ChipComposer,MentionMenu,mentions,mentionScopes,agentAddress,mentionMenu.css}`、`models/modelSelector.ts`、`ComposerModelPicker.tsx` | `@file:` 与 `@skill:` 分别筛选文件和技能。`@m:` / `^` 在新草稿中通过 `models.get` 与选择器共用模型目录，连接后读取 `session.models.mentions`。`@agent:` 同时列出启用的角色与可联系的本地实例。角色随正文提交，句首选中的 `agent://` 实例作为收件人。 |
| 草稿技能引用 / 候选与移除 | `composer/{ChipComposer.tsx,MentionMenu.tsx,useDraftSkills.ts,skillEditor.ts,mentions.ts}`、`skills/{skillUsage,runtimeSkills}.ts`、`SkillsDrawer.tsx` | `/skill:`、`@` 与面板共用草稿技能状态，已连接会话读取 `session.skills.list`，冷草稿和旧端读取 `skills.get` |
| 输入框托盘 / 发送恢复 | `composer/{ComposerTray.tsx,trayModel.ts,composerTray.css,HintProgressSection.tsx,PendingPromptRecovery.tsx,draftStore.ts}` | 未确认发送的副本按会话隔离，只能手动恢复、追加或移除；后台交接与工具提示共享面板，已提交、定时和本地草稿各自独立 |
| 输入框折叠 / 模型 / 模式 / 速度 / 权限 / 队列条 | `composer/{ComposerShortcuts.tsx,useComposerCollisionCollapse.ts}`、`ComposerModelPicker.tsx`、`ComposerModePicker.tsx`、`ComposerApprovalPicker.tsx`、`MessageQueueBar.tsx`、`composer/{ThinkingSlider.tsx,thinkingSlider.css,ComposerSpeedControl.tsx,queueEdit.ts,RuntimeQueueBar.tsx,RuntimeQueue.tsx,ServiceTierPicker.tsx}`、`models/SessionModelRecovery.tsx`、`preview/{runtimeQueuePreview,sessionGuiPreview}.ts`；Runtime `services/{model-control-service,runtime-queue-service,session-gui-service,queued-compaction-service,compaction-yield}.ts`、`contracts/{runtime-queue,session-gui}.ts` | `session.model.set` / `session.thinking.set` / `session.speed.get,set` / `permissions.mode.set`；普通回车由 Host 分会话排队，手动追加使用原生队列；Runtime 队列支持 `session.queue.get/remove/promote/edit/restore`（`RuntimeQueue.tsx` / `ServiceTierPicker.tsx` 仅作旧 Runtime 回退） |
| 语音听写 / 输入预测 | `composer/{DictationControl.tsx,DictationDetails.tsx,dictationSession.ts,dictationEditor.ts,dictationKeyboard.ts,useWordPrediction.ts}`、`media/liveCapture.ts`、`preview/{dictationPreview,predictionPreview,nextMessagePreview}.ts`、`preview/DictationDemo.tsx`；Desktop `dictation-audio.ts`、`prediction.ts`；Runtime `services/{dictation-capture,dictation-configuration,prediction-service,prediction-engine,message-prediction}.ts`；原生 `predict/client.ts` | 听写走 `dictation.inspect/open` 与私有音频流（说明见 [语音听写](../docs/dictation.md)）；本地 n-gram 与下一消息预测走私有通道不入 Bridge 事件 |
| 审批 / 原生 HTML 表单 / Ask 图片 / Plan 评审 | `InteractionDeck.tsx`、`deck/{ApprovalCard,FormCard,FormFields,AskCard,AskImages,QueuedDeck,InteractionFailure,PlanCard,PlanCreatedCard,PlanWorkspace,PlanSourceEditor,PlanAnnotatedBody,PlanExecutionPicker,QuestionHeightHandle}.tsx`、`deck/{FormSession,formPages,askContent,interactionResponse,askGenie,interactionGate,planDocument,planSections,planFeedback}.ts`、`preview/{formPreview,deckFixtures}.ts`、`preview/PreviewDeck.tsx`；Host `interaction-map.ts`；Runtime `remote-extension-ui.ts`、`services/{interaction-port,form-presentation,mode-control-service}.ts`、`form-protocol.ts`、`contracts/{forms,interactions,ask-attachments,plan-review}.ts`；原生 `extensions/wrapper.ts`、`approved-plan.ts` | 表单正文瞬时 `interaction.form.read` 不进账本；审批支持 Ask and remember、`steerPastApproval` 与租约隔离；Ask 回答支持混排 `[Image #N]`；Plan 紧凑卡可拖高、展开大页支持源码/预览联动与章节批注，批准支持 `execute`/`compact`/`keep` |
| BTW 旁路问答与子代理 BTW | `btw/{BtwPanel.tsx,AgentBtwPane.tsx,useBtwSession.ts}`、`preview/{btwPreview,agentBtwPreview}.ts`；Host `btw-events.ts`；Runtime `services/{btw-service,agent-btw-service,btw-injection,upgrade-service}.ts` | `/btw` → `btw.ask/abort/branch/history.list,read/followUp/images.resolve`；窗口由 `dock/` 管理；子代理 BTW 走 `agent.btw.read/ask/abort` 独立状态槽；说明见 [BTW](../docs/btw.md) |
| 侧栏运行态 / 环境卡 / 上下文卡与查看器 | `sessionLifecycle.ts`、`sidebar/{threadRunning,threadWait,threadTrailing}.ts`、`sidebar/{ThreadSpin,ThreadTrailingSlot}.tsx`、`environment/{EnvironmentCard.tsx,environmentCardModel.ts,environmentCard.css}`、`conversation/{ContextCard.tsx,contextCard.css,SessionCompactionInput.tsx,useSessionCompaction.ts,PromptCachePanel.tsx}`、`contextViewer/{ContextInspector.tsx,contextViewMath.ts,contextViewer.css}`、`preview/{environmentCardPreview,contextCardPreview,contextViewPreview}.ts`、`ExtensionLinks.tsx`；Runtime `services/{session-compaction-service,session-compaction-policy,context-view-service,extension-links-service}.ts`、`contracts/context-view.ts` | 侧栏右侧槽优先级 `wait → running → completed → new-draft → draft-icon → time`；Context 卡支持四组身份色分段与 `session.compaction.get/set/read` 阈值覆盖；`ContextInspector` 经 `context.view.*` 瞬时采样只读快照 |

Host 侧对话事件：`packages/studio-host/src/conversation-events.ts`。
Runtime 投影：overlay `services/conversation-live-projector.ts`、`services/conversation-projector-hub.ts`、`services/conversation-entry-identity.ts`（文本 16ms / 64 字、工具输出 16ms / 4 KiB 无损合流，同步背压不丢事件）。
持久 transcript：overlay `services/session-transcript-service.ts`；Host `session-archive-reader.ts`（`session.transcript.readPage`）。
会话切换数据入口：`conversationWorkspace/{projectReads,client}.ts`；Desktop `project-read-services.ts`；`packages/host-client-api/src/shared-reads.ts`；归档 `session-archive-{reader,pool,worker}.ts`；说明见 [会话切换重构](../docs/session-switch-refactor-20261110.md)。

## 会话、归档、Telemetry

Time Travel：`history/TimeTravel{Activation,Dialog,Pane}.tsx`、`history/useTimeTravelSettings.ts`、`history/timeTravel.css`、`settings/TimeTravelSettings.tsx`、`preview/timeTravelPreview.ts`（验收 `apps/renderer/time-travel-harness.html?preview=1`）；Host `time-travel-service.ts`、`time-travel-port.ts`、`packages/studio-host/src/time-travel-store.ts`、`session-archive-reader.ts`；契约 `packages/client-contract/src/time-travel.ts`、`packages/studio-protocol/src/contracts/time-travel.ts`；Runtime `services/time-travel-boundary.ts`、`services/tree-service.ts`、原生 `session/agent-session.ts`。说明见 [Time Travel](../docs/time-travel.md)。

| 功能 | Renderer / Host / Desktop | Runtime overlay / 契约 |
| --- | --- | --- |
| 本机托管 Chat、冷恢复与 Chat → Agent | `studio-protocol/contracts/session-kind.ts`、`studio-host/{workspace-registry,session-catalog}`、Desktop `{host-factory,host-composition,session-commands,runtime-session,single-runtime-worker}` | `host/{bootstrap,session-recreate}`、`services/{mode-control-service,fork-service}`、`state-projector.ts`；CLI、SDK、Provider 接缝按 `scripts/omp-seam.mjs` 分组 |
| 侧栏会话排序与分页外运行项 | `sidebar/{AppSidebar,useSidebarActivity,expandMemory}`；Desktop `runtime-session.ts`、`session-commands.ts` | 历史活动复用审批记录扫描；文件修改时间独立去重 |
| 侧栏分叉树（嵌套、折叠、移出 / 移回） | `sidebar/{AppSidebar,forkTree,ForkTreeRow,ThreadSpin,useProjectHistories,useSidebarActivity}`、`styles/sidebar.css`「分叉树」、`workbench/AppShell.tsx`（`openForkedSession`）、`composer/{draftStore,draftSanitize}`、`preview/fixtures.ts`（`forkOf`）；Host `session-catalog.ts`（`forkedFromSessionId`）→ Desktop `session-commands.ts` → facade `history.ts` | 来源取自会话头 `parentSession`，续写副本不算分叉；按顶层会话分页，按需补查页外祖先，未发送的分叉随草稿保存来源。折叠与移出按执行目标、工作区及会话隔离（`omp.sidebar.forkTree`），预览只留内存 |
| 侧栏对话树、历史路径与独立子会话 | `sidebar/{AppSidebar,TargetProjectHistory,forkTree,ForkTreeRow,SessionPathRow,useSidebarActivity,useProjectHistories}`、`styles/sidebar.css`、`conversationWorkspace/store.ts`、`workbench/{AppShell,WorkbenchCanvas}` | Host `session-catalog.ts` 解析 `parentSessionId`、`forkPointId` 与唯一的 `originLeafId`，经 Desktop `session-commands.ts` 和 facade `history.ts` 到达对应工作区。折叠、移出与移回只改布局。历史路径按会话去重，单击预览，双击走 `session.tree.navigate`，右键复用对比、回退与分叉确认。 |
| 分叉图、兄弟分支对比与细粒度回退 | `conversation/rewind/{BranchMapDialog,BranchTree,BranchCompare,RewindOptionsPanel,branchModel}`、`HistoryPage.tsx`、`history/HistoryBranchFold.tsx`、`preview/usePreviewHistory.ts`、`sidebar/AppSidebar.tsx`、`workbench/AppShell.tsx` | 按所属会话处理归档与跳转，支持首问搜索和键盘树导航。`services/{session-tree-view,tree-service,rewind-service}.ts`，`session.tree.graph/compare/navigate` |
| 工作目录迁移、本地交接与 AGY 导入 | `conversation/{MoveSessionDialog,LocalHandoffDialog}.tsx`、`SessionImportPanel.tsx`、Desktop `chrome-api.ts` → `workspace-shell-ipc.ts` | `services/{session-portability-service,upgrade-service}.ts`，`session.move`、`session.handoff.local.*`、`session.import.*` |
| 创建 / 恢复 / 永久删除 | Desktop `session-commands.ts`；Host `session-catalog.ts`、`session-delete-service.ts`、`session-purge-maintenance.ts`；`history/DeleteSessionDialog.tsx` | `services/session-control-service.ts`、`session-purge-worker.ts`、`contracts/session-lifecycle.ts`；清理 transcript / artifacts / 遥测 / 绑定 / 租约 / pin |
| 归档 / 解档 / 归档检索 | Host `session-archive-service.ts`；Desktop `session-commands.ts`；`sidebar/sessionArchiveCoordinator.ts`、`conversationWorkspace/store.ts`、`workbench/AppShell.tsx`、`HistoryPage.tsx`、`history/{NativeArchivePane,ArchiveExplorer}.tsx`、`settings/{appSettings.ts,archiveConfirmation.ts,LocalSettings.tsx}`、`preview/{archiveConfirmationPreview,archivePreview}.ts` | `archive-protocol.ts`、`services/archive-service.ts`；原生 `archive/{archive,transcript,activity}.ts`；`archive.sessions.list/recaps.list/prompts.search/session.inspect` |
| 新建对话选择工作树与首发进度 | `git/{WorkbenchBranchMenu,DraftWorktreeOptions}.tsx`、`git/useWorkbenchBranches.ts`、`workspaces/{draftWorktreeLaunch.ts,WorktreeLaunchCard.tsx}`、`preview/PreviewWorktreeLaunch.tsx` | `apps/desktop/src/conversation-coordinator.ts` 与发送前的会话准备共用 `packages/client/src/worktree-launch.ts`。Runtime 通过 `worktrees.session.create`、`worktrees.session.create.status/cancel` 校验基准提交、报告进度和取消结果 |
| 会话 Worktree 与恢复范围 | `workspaces/{SessionWorktreesPane,WorktreeHookProgress}.tsx`、`history/{ResumeScopePane,SessionPicker}.tsx`、`history/sessionPicker.css`、`preview/resumeScopePreview.ts` | `services/session-worktrees-service.ts`、`contracts/session-worktrees.ts`；原生 `worktree/` 创建/退出规划与恢复范围选择 |
| 会话迁移 / 外部导入 / 透明压缩 | `history/SessionPortabilityPane.tsx`、`SessionImportPanel.tsx`、`diagnostics/SessionCompressionPane.tsx`、`preview/runtimeUpgradeFixtures.ts`；Desktop `session-commands.ts`、`runtime-media-files.ts` | `services/{session-portability-service,session-compression-service,maintenance-service}.ts`、`contracts/{session-portability,session-compression}.ts`；支持 Claude/Codex 导入与 NTFS/APFS 透明压缩 |
| 标题元数据 / 费用预算 / 居民与租约 | `history/{useSessionTitles.ts,SessionTitleMark.tsx}`、`models/SessionBudgetPane.tsx`、`telemetry/useViewedSessionTelemetry.ts`；Host `thread-binding-store.ts`、`session-broker.ts`、`session-registry.ts`、`session-lease-store.ts`、`command-ledger.ts`、`receipt-registry.ts`、`session-telemetry-store.ts`、`telemetry-probe.ts` | `services/{session-titles-service,session-options-service,interaction-port}.ts`、`command-arbiter.ts`、`session-telemetry.ts`、`session-telemetry-probe.ts`；`residents.list`、`session.telemetry.read`、`session.titles.inspect` |

## Agent Hub、Skills、MCP、模型

| 功能 | UI / 预览 | Host / Desktop 适配 | Runtime overlay / 契约 |
| --- | --- | --- | --- |
| 智能分、价格前沿与 Google 授权 | `models/{ModelFrontierChart,NativeModelAccessPane,AccountStatusPane}.tsx`、`ComposerModelPicker.tsx` | `host-client-api/src/omp-models-adapter.ts`、`catalog/model-catalog-v1.json` | `services/{model-auth-service,account-status-service}.ts` |
| 分层扩展与外部代理 | `capabilities/ExtensionLayersPane.tsx`、`agents/SubagentRuntime195.tsx` | `host-client-api/src/facade/runtime.ts` | `services/{extension-layers-service,agent-hub-service,job-service}.ts` |
| Agent Hub / 子代理 / 有序步骤与账号池 | `AgentHub.tsx`、`SubagentsPanel.tsx`、`agents/hub/{HubDossier,HubAgentOverview}.tsx`、`agents/{TaskAssignmentEditor,TaskStepsView}.tsx`、`models/{AgentModelDetails,AgentAccountRules}.tsx`、`models/useAgentAccountPools.ts`、`settings/TaskDelegationSettings.tsx`、`conversation/persistedSessionAgents.ts`、`hubPreview.ts`、`preview/{taskSpawnPreview,taskStepsPreview,agentModelPreview}.ts` | `omp-agent-definitions-adapter.ts`（`.omp/agents/*.md`）；写操作仅 live 会话，历史只读；`accounts.pool.get/set` 按代理保存 | `services/{agent-hub-service,agent-conversation-service,studio-thread-service,task-options-service,agent-model-service,job-service}.ts`、`contracts/{agents-jobs,runtime-upgrade,agent-model}.ts`；原生 `task/{executor,steps}.ts`、`irc/mesh.ts` |
| 批量评审 / Judge / 评测工作区 / Ratchet / 基准测试 | `judgments/{JudgmentsPane,JudgeModelPane}.tsx`、`evaluation/{EvaluationWorkspace,EvaluationConfig,EvaluationResults,EvaluationActivity,EvaluationPage,RatchetPane}.tsx`、`evaluation/evaluationPolling.ts`、`models/{BenchmarkPane,BenchmarkAccountPicker}.tsx`、`preview/{judgmentsPreview,evaluationPreview,benchmarksPreview}.ts` | Host `evaluation-coordinator.ts`、`evaluation-row-index.ts`；Desktop `evaluation-workspace.ts`；说明见 `docs/evaluation.md` | `services/{judgment-service,evaluation-workspace-service,evaluation-ratchet-runner,ratchet-service,ratchet-boundary,benchmark-service}.ts`、`benchmarks-protocol.ts`、`contracts/benchmarks.ts`；原生 `eval/judgment-batch-bridge.ts`、`cli/bench-cli.ts` |
| Skills / Skillshare / 能力中心 / 提示词模板 | `SkillsDrawer.tsx`、`skills/{skillUsage,runtimeSkills}.ts`、`skillshare/{SkillsharePane.tsx,skillshare.css}`、`CapabilitiesPage.tsx`、`capabilities/{PromptTemplatesPane,RuntimeCatalogShared,RuntimeCatalogPanes,CapabilityEditor}.tsx`、`capabilities/promptTemplates.css`、`skillsPreview.ts`、`capabilitiesPreview.ts`、`preview/{skillsharePreview,runtimeCatalogPreview}.ts` | `omp-extensibility-adapter.ts`；Desktop `chrome-skillshare.ts`、`chrome-skillshare-shared.ts`；`skills.reveal/revealRoot` 开目录，Slash 页用 `visibleSlashCatalog()` | `services/{runtime-catalog-service,managed-skills-service,skillshare-service,command-manifest-service}.ts`、`skill-prompt-expansion.ts`、`contracts/{runtime-catalog,skillshare}.ts` |
| MCP 连接与 OAuth / instructions | `CapabilitiesPage.tsx`、`capabilities/{McpRuntimePane,McpMountForm,McpAuthActions}.tsx`、`capabilities/mcpRuntime.css`、`capabilitiesPreview.ts` | `omp-mcp-adapter.ts`、`omp-mcp-probe.ts`；`mcp.get/setEnabled/refresh/test/logs.get/setInstructions` | `services/{mcp-auth-service,runtime-catalog-service}.ts`、`contracts/mcp-auth.ts`；原生 `oauth-reauth.ts`；独立 `mcp.runtime.status` 读实时连接与脱敏失败原因 |
| 反汇编器 / 会话本地文件与分页资源 | `capabilities/{DisassemblerPane,DisassemblerDatabaseTools,LocalFilesPane,ResourcesPane}.tsx`、`capabilities/{disassembler.css,resources.css}`、`files/{FileTextEditor.tsx,logDisplay.ts}`、`preview/{disassemblerPreview,resourcesPreview}.ts` | 文件树二进制入口；`/local` 或日志链接打开会话内 Dock 浮窗 | `services/{disassembler-service,resource-service}.ts`、`disassembler-protocol.ts`、`contracts/{disassembler,resources}.ts`；原生 `disasm/`、`overlay/packages/coding-agent/src/disasm/studio-worker-helpers.py` |
| 模型配置 / 发现 / 引擎 / 图标 / 角色与压缩 | `ModelConfigPage.tsx`、`models/{fetchedModels,providerYaml,runtimeModels,modelParameterDraft,webSearchChain,useSearchCredentials,useListReorder}.ts`、`models/{modelPresentation,ModelAvailabilityStrip,ModelSystemTemplates,ModelPresetsPane,SessionOptionsPane,ModelParameterEditor,ModelCompactionPane,WebSearchPanel,WebRoleChain}.tsx`、`ModelDelegationList.tsx`、`models/config/{FetchedModelsPanel,ProviderControls,ProviderEngineFields,ProviderLimitField,RoleControls}.tsx`、`models/providerIcon/{ProviderIcon,ProviderIconEditor,providerIconModel,providerIconStore}.ts(x)`、`preview/{modelConfigFixtures,modelServicesPreview,modelAdaptationPreview,modelCompactionPreview}.ts` | `omp-models-adapter.ts`、`models-yml.ts`、`model-config-yaml.ts`、`yaml-document.ts`、`model-adaptation.ts`、`model-role-migration.ts`、`web-routing.ts`、`runtime-model-snapshot.ts`、`omp-discovery/`；`packages/client-contract/src/{provider-yaml-draft,model-pricing}.ts`、`packages/host-client-api/test/provider-yaml-draft-parity.test.ts`；Desktop `provider-icon.ts`、`managed-browser-favicon.ts`；`scripts/model-catalog.mjs`；说明见 [模型适配](../docs/model-adaptation.md) | `services/{model-roster-service,model-available-snapshots,model-system-templates-service,search-credentials-service,session-options-service,feature-settings-service,runtime-settings-service,model-control-service}.ts`、`session-options-protocol.ts`、`contracts/{model-services,session-options}.ts`、`model-kinds.ts`；原生 `system-prompt.ts` |
| 原生登录 / Antigravity / 账户额度 | `models/{NativeModelAccessPane,RuntimeCredentials,AccountStatusPane,AccountBudgetTable}.tsx`、`models/useModelAuth.ts`、`preview/{modelServicesPreview,accountsPreview}.ts` | 托管 Antigravity 倒计时与暂停恢复；USD Key/User 预算与 5h/weekly/Fable 窗口只读刷新 | `services/{model-auth-service,antigravity-readiness,account-status-service}.ts`、`antigravity-mcp-{command,worker,smoke}.ts`、`contracts/accounts.ts` |
| 媒体产物库 / 生成 / Live 语音 | `MediaPage.tsx`、`media/{ArtifactLibraryPane,MediaWorkbench,AudioCapturePane,LiveAudioPane}.tsx`、`media/{liveCapture,webrtcCapture}.ts`、`preview/{mediaPreview,mediaWorkbenchPreview,liveAudioPreview}.ts` | Host `artifact-library.ts`；Desktop `chrome-artifacts.ts`、`runtime-media-files.ts`、`media-upload.ts`、`live-audio.ts` | `services/{media-service,media-files,live-service,live-audio-service}.ts`、`contracts/{media,live-audio}.ts` |
| Token 用量 / 生成速度 / 离线计数 / 统计页 | `usage/{tokenUsage.ts,TokenUsagePanel.tsx,tokenUsagePanel.css,TokenCounterPane.tsx,tokenCounter.css,GenerationSpeed.tsx,GenerationSpeedChart.tsx,generationSpeedModel.ts,speedChartGeometry.ts,generationSpeed.css}`、`StatisticsPage.tsx`、`preview/{tokenUsagePreview,generationSpeedPreview,fixtures}.ts` | `omp-usage-adapter.ts`、`usage-db.ts`（`omp stats.db` Worker 聚合）；`stats.dashboard` 拉起 `omp stats`（`OMP_STATS_NO_OPEN=1`）内嵌 iframe；验收入口 `apps/renderer/token-usage-harness.html` | `session-telemetry.ts`、`generation-speed.ts`、`state-projector.ts`、`tokens.count` |

预览 fixture 均留在 `apps/renderer/src/preview/`，禁止写入 Host。

## Git / GitHub / 工作区文件

Git **不走 Runtime Bridge**，由桌面主进程实现、Facade 转调。

| 功能 | UI | 实现 |
| --- | --- | --- |
| 输入框分支与增删统计 | `git/useGitContext.ts`、`conversationWorkspace/projectReads.ts`、`workbench/WorkbenchCanvas.tsx` | `apps/desktop/src/git-service.ts` → `git.repository.head`、`git.repository.changesSummary`，完整状态和分支列表按需加载 |
| 状态 / 暂存 / 提交 / 快捷卡 | `git/{GitStatusPanel,GitDockMeter,GitQuickCard,GitWorkspaceContext,GitPanelSplit,GitMoreActionsMenu,GitPatch}.tsx`、`git/{useGitRepository,useGitQuickReads,treeStatus}.ts`、`workbench/WorkbenchCanvas.tsx`（新对话上下文条） | `apps/desktop/src/{git-service,git-log}.ts` → `git.execute` / `git.repository.get` / `git.diff.get` / `git.log.list` / `git.commit.*`；操作 kind 见 `packages/client-contract/src/git.ts` |
| 选择性提交（Selective Commit） | `commit/{SelectiveCommitPane,SelectiveCommitLauncher}.tsx`、`commit/selectiveCommitSource.ts`、`preview/selectiveCommitPreview.ts`；入口在 `git/GitStatusPanel.tsx`、`conversation/ChangesPanel.tsx`、`/commit` | Runtime `services/commit-service.ts`、`commit-protocol.ts`、`contracts/selective-commit.ts`；原生 `commit/selective/{draft,apply,prelude-definition}.ts` |
| GitHub / GitLab 协作与引用胶囊 | `git/{GitWorkbench,GitHubPanel,ForgeCollection,GitLabPipelines}.tsx`、`composer/{gitCommitReference.ts,githubReference.ts,GitHubReferencePreview.tsx,referenceCodec.ts}`、`preview/githubPreview.ts` | Desktop `{github-service,github-reads,gitlab-service}.ts`；GitLab 支持自建域名与 `mr://`；验收 `apps/renderer/github-harness.html?preview=1&marks=off` |
| 工作区注册 / 移动 / 移除 / 失效恢复 | `workbench/{MoveProjectDialog,RemoveProjectDialog}.tsx`、`diagnostics/WorkspaceRecoveryPane.tsx`、`preview/fixtures.ts` | Host `workspace-registry.ts`、`workspace-move.ts`、`omp-workspace-adapter.ts`；Runtime `project-move-worker.ts`；`workspace.open/pick/openPath/move/remove/forgetUnavailable` |
| 文件树与 Explorer 活动/菜单 | `sidebar/WorkspaceTree.tsx`、`sidebar/treeKeyboard.ts`、`conversation/explorerFileActivity.ts`、`menus.tsx`（`FileRowMenu`） | `workspace.fileTree` → Desktop `workspace-files.ts`、`workspace-shell-ipc.ts`、`workspace-shell-shared.ts`、`external-editor.ts`、`dropped-paths.ts` |
| 全机文件浏览器与无覆盖重命名 | `fileBrowser/{FileBrowserDock,FileBrowserPanel,FileBrowserChrome,FileBrowserViews,VirtualFileRows}.tsx`、`fileBrowser/{useFileBrowser,fileBrowserSource,fileBrowserLinks}.ts`、`preview/fileBrowserPreview.ts` | `fs.places/list/file.*/directory.*` → Desktop/SSH 共用 `system-files.ts`、`file-io.ts`、`platform/windows-volumes.ts`、`platform/file-rename.ts`；说明 `docs/file-browser.md`，验收 `apps/renderer/file-browser-harness.html` |
| 通用文件窗口 / 路径链接 / Office 预览 | `files/{FileDockInstances,FilePane,FileTextEditor,ImagePane,PdfPane,SpreadsheetPane,OfficePane,FileHeader,FileStatusBar,FileViewerSettings,fileLinks}.tsx`、`files/{imageEdit,fileDocuments,fileTypes,pathResolution,fileBackend,gitMarks,fileActions,filePreferences}.ts`、`preview/filesPreview.ts` | `workspace.file.*`、`workspace.paths.resolve`；Desktop `file-resources.ts`（`omp-file:` Range）、`office-component{,-manifest}.ts`、`office-process.ts`、`file-viewer-ipc.ts`；打包 `scripts/office-component.mjs`、`scripts/office-component-smoke.mjs`、`.github/workflows/office-component.yml`；说明 `docs/file-viewer.md` |

## 终端、窗口铬、设置、诊断

这些通道 **不是** Host `DESKTOP_IPC_CHANNELS`，在 preload 上是独立冻结对象。

| 功能 | Renderer | Desktop / Runtime |
| --- | --- | --- |
| 底栏终端 / 右键菜单 / 命令块 / 录制 | `TerminalPane.tsx`、`terminalSessions.tsx`、`TerminalContextMenu.tsx`、`terminalInteractions.ts`、`settings/TerminalSettings.tsx`、`conversation/{CommandBlock.tsx,commandBlock.css}`、`highlight/commandLanguages.ts`、`recordings/{TerminalRecordingControls,RecordingPlayer}.tsx`、`recordings/{format.ts,recording.worker.ts}` | `terminal-ipc.ts`、`terminal-pty.ts`、`terminal-batch.ts`、`terminal-shared.ts`、`terminal-command.ts`、`terminal-recording.ts`、`remote/terminal.ts`、`security.ts`；支持 `.studiocast` / `.ompcast` 回放 |
| tmux 控制模式 | `TerminalPane.tsx`、`terminalTheme.ts`、`tmux/TmuxWindowView.tsx`、`tmux/*.tsx`、`terminalSessions.tsx`、`preview/tmuxPreview.ts` | `apps/desktop/src/tmux/*.ts`、`terminal-ipc.ts`、`preload.ts`；SSH 管道 `tmux -u -C`，说明 `docs/tmux.md` |
| 托管浏览器 / WebMCP / Chrome Relay / 兼容观察 | `browser/{BrowserDockInstances,ManagedBrowserPane,BrowserToolbar,BrowserStartPage,BrowserReferenceTray,BrowserViews,BrowserPane,WebMcpPane,ChromeRelayHostPane,browserLinks}.tsx`、`preview/ManagedBrowserDemoPage.tsx`、`browser/{browserDockSync,browserSessions,useBrowserPresentation,browserNativeBackend,useNativeBrowserObservation,terminalBrowserLinks}.ts`、`browser/managedBrowser.css`、`composer/browserReference.ts`、`preview/{managedBrowserPreview,browserPreview,webmcpPreview,chromeRelayPreview}.ts` | Desktop `managed-browser{,-store,-relay,-ipc,-shared,-picker,-address,-favicon,-activity}.ts`、`browser-observation.ts`、`chrome-api.ts`；Runtime `services/{managed-browser-service,browser-observation-service,browser-observation-adapter,browser-tab-control,chrome-relay-host-service}.ts`、`chrome-relay-host-protocol.ts`、`contracts/{managed-browser,browser-observation,webmcp}.ts`；说明 `docs/browser.md`，验收 `apps/renderer/browser-harness.html?preview=1`、`scripts/browser-native-smoke.cjs` |
| Computer Use | `browser/ComputerPane.tsx`、`computer/{ComputerWorkspace,ComputerFrameView,ComputerActivity,ComputerStructure,ComputerSettings}.tsx`、`computer/workspaceSource.ts` | Runtime `computer-workspace-protocol.ts`、`services/{computer-workspace-service,computer-observation-service}.ts`；Desktop `computer-frames.ts`；说明 `docs/computer-use.md`，验收 `apps/renderer/computer-harness.html` |
| Background Tasks / 服务控制 / 遗留进程 | `backgroundTasks/{BackgroundTasksDock,BackgroundTasksPanel,BackgroundTaskMenu}.tsx`、`backgroundTasks/useBackgroundTasks.ts`、`services/{ServicesPane,LeftoverProcesses}.tsx`、`preview/{backgroundTasksPreview,servicesPreview}.ts` | `contracts/workbench.ts` → Runtime `services/workbench-service.ts`、原生 `launch/services.ts`、`tools/bash.ts`；Desktop `service-definitions.ts`、`chrome-services.ts`；验收 `apps/renderer/background-tasks-harness.html?preview=1&marks=off&window=1` |
| 图形预览（3D / SVG / 数值表） | `graphics/{GraphicPreview,GraphicScene,SvgFigureImage}.tsx`、`graphics/{previewActivity,graphic-result-cache,indexed-normals}.ts`、`conversation/{NumericMarkdownTable,LazyMermaid}.tsx` | Desktop `security.ts`、`graphic-protocol.ts`、`chrome-artifacts.ts`；`apps/renderer/graphic-preview.html` 沙箱 iframe，32 MiB / 12 项几何缓存 |
| GPU / 低配档位 / 标题栏 / 应用图标 / 外部链接 | `perf/{tierControl,tiers}.ts`、`perf/tiers.css`、`themeChromeSync.ts`、`workbench/WindowCaptionButtons.tsx`、`apps/renderer/public/icon.png`、`apps/renderer/public/favicon.ico` | `perf-profile{,-cache,-shared}.ts`、`titlebar-overlay.ts`、`window-controls{,-shared}.ts`、`platform/windows-snap-layout.ts`、`native/win32-snap-layout/`、`app-icon.ts`、`chrome-open-url.ts`、`development-tools.ts`；预览与安装版使用独立 `AppUserModelId` |
| 系统通知、任务栏、托盘与全局活动中心 | `notifications/{activityStore,serviceDismissals,useActivityCoordinator,DesktopShellBridge,ActivityCenter,activityCenter.css,notificationPreview}`、`settings/desktopNotice.ts`、`ToastHost.tsx`、`Titlebar.tsx`、`settings/LocalSettings.tsx` | `chrome-notify{,-shared}.ts`、`platform/{taskbar,taskbar-icons,app-lifecycle}.ts`、`shell-prefs-store.ts`、`tray.ts`、`main.ts`、`composition.ts` |
| 应用更新（GitHub Release）与 Windows 安装包 | `AppUpdateDialogHost.tsx`、`AppUpdateDialog.tsx`、`preview/updatePreview.ts`、`notifications/{DesktopShellBridge,ActivityCenter}.tsx`、`settings/{appUpdate,updateDialogState,updates,UpdateAutomationSettings,UpdateSettings,DesktopUpdateRecovery}` | Desktop `update-coordinator.ts`、`unified-updates-ipc.ts` 负责后台下载、取消与重启前核对就绪版本；`update-discovery.ts`、`differential-artifact.ts`、`electron-update-adapter.ts`、`chrome-updates.ts`、`chrome-app-update.ts`；`packaging/electron-builder.yml`、`packaging/nsis/custom.nsh`、`packaging/ui/`（`wizard.js`）、`packaging/installer-host/InstallerHost.cs`（`packaging/installer-shell/` 仅本地预览）；`scripts/{build-update-assets-v2,verify-update-assets-v2,publish-update-release}.mjs`；详见 `docs/updates.md`、`doc/background-update-download-tech-design.md` |
| Plan 另存为对话框 | `workbench/WorkbenchCanvas.tsx`、`deck/PlanCard.tsx` | `workspace-shell-shared.ts`、`workspace-shell-ipc.ts`、`plan-save-path.ts` → `mode.plan.review.saveAndQuit` |
| 设置页与各类原生/本机配置 | `SettingsPage.tsx`、`settings/{catalog.ts,LocalSettings.tsx,SettingsPanels.tsx,ModelServicesSettings.tsx,UpdateSettings.tsx,SettingsScope.tsx,MemoryCredentialPane.tsx,UnsupportedSettings.tsx,tabs.tsx,TodoBackendSettings.tsx,BashRulesEditor.tsx,ToolInterceptorRulesEditor.tsx,AdvisorConfigPane.tsx,DictationSettingsPane.tsx,PredictionSettingsPane.tsx,PredictionSettings.tsx,FontSettings.tsx,BackgroundSettingsPane.tsx,NativePreferencesPane.tsx,FeatureSettingsPane.tsx}`、`settings/registry/`、`settings/typography.ts`、`styles/typography.css`、`background/{AppBackgroundLayer,BackgroundProvider,backgroundLibrary}`、`preview/{settingsPreview,backgroundPreview,todoBackendPreview,featureSettingsPreview}.ts` | 统一设置入口为 `settings/registry/`（`NativePreferencesPane` / `FeatureSettingsPane` 仅作历史兼容）；Hindsight 令牌走 Desktop `memory-credentials{,-ipc,-shared}.ts`、`remote/connected-services.ts` → Runtime `hindsight-credential.ts`；Todo/特性/审批/Advisor 走 Runtime `services/{todo-backend-service,feature-settings-service,native-preferences-service,configuration-approval,cfg-service,idle-maintenance-service,advisor-config-service,runtime-feature-service}.ts`、`feature-settings-protocol.ts`、`runtime-features-protocol.ts`、`contracts/{todo-backend,feature-settings,runtime-features}.ts`；字体见 `docs/fonts.md` |
| 界面语言与跨进程同步 | `i18n/I18nContext.tsx`、`composer/{commands,serialize,editorDom}.ts` | Desktop `desktop-language{,-shared}.ts`、`runtime-session.ts`、`remote/{transport,server,wire}.ts`、`project-read-services.ts`；经 `studio.locale` / `desktop.language` 同步 |
| 请求卡顿、实时诊断与性能导出 | `conversation/RequestStallDetails.tsx`、`diagnostics/{RequestDebugPanel,PerfDiagnosticsPane}.tsx` | `services/{request-diagnostics-service,process-diagnostics-service}.ts`，`diagnostics.request.read/abortAndRetry`、`diagnostics.perf.read/export` |
| 原生设置与预览快照 | `settings/registry/{SettingsRegistryPane,settingsRegistryPreview,runtimeSettingLocales,domainMapping}` | `settings-registry-protocol.ts` 筛选 `orderedSettings()`，`services/settings-registry-service.ts` 提供层来源、作用域与原生默认值 |
| 诊断页 / 进程内存 / Runtime 诊断 / 维护导出 | `DiagnosticsPage.tsx`、`diagnosticsModel.ts`、`runtimeEnsure.ts`、`RuntimeLossBanner.tsx`、`ActionProgressBar.tsx`、`updateCheck.ts`、`ProcessMemoryPanel.tsx`、`processMemory.ts`、`diagnostics/{NativeMaintenancePane,ProcessDiagnosticsPane}.tsx`、`preview/{fixtures,memoryPreview,maintenancePreview,diagnosticsPreview}.ts` | Desktop `chrome-logs.ts`、`chrome-metrics{,-shared}.ts`、`platform/windows-process-memory.ts`、`runtime-install.ts`、`session-commands.ts`、`runtime-media-files.ts`；Runtime `services/{maintenance-service,process-diagnostics-service}.ts`、`contracts/{maintenance,process-diagnostics}.ts`；验收 `apps/renderer/memory-harness.html` |
| 组装顺序 | — | `host-factory.ts` → `host-composition.ts` → `composition.ts` → `main.ts`；`runtime-startup.ts` 持有后台 Runtime 初始化与维护串行任务 |

Host 传输通道只有：`bootstrap` / `query` / `command` / `subscribe` / `event` / `close`（`packages/transport-desktop/src/channels.ts`），不要新增通用 `invoke(channel, payload)`。

## 平台层（Windows / macOS / Linux）

平台差异集中在 `apps/desktop/src/platform/`，其余模块沿用 `{ platform, env, … }` 注入，不再散落 `process.platform`。Windows 的路径、文件名与行为由金样测试逐字钉住。

| 主题 | 文件 | 说明 |
| --- | --- | --- |
| 数据 / 日志 / Runtime / 更新目录 | `platform/desktop-paths.ts`、`scripts/runtime-signing-keys.mjs` | Windows `%APPDATA%` / `%LOCALAPPDATA%`；macOS `~/Library/Application Support/omp-studio`；Linux `$XDG_CONFIG_HOME/omp-studio`（回退 `~/.config`） |
| 登录 shell 环境 / CLT 垫片 | `platform/{login-env,developer-tools}.ts`、`git-process.ts` | macOS / Linux 图形启动时从登录 shell 采环境（日志 `desktop.login_env`）；macOS CLT 缺失时不触发 `/usr/bin/git` 安装框，直接报 `CAPABILITY_UNAVAILABLE` |
| 进程树终止 / 单实例锁 / Owner-only 权限 | `platform/process-tree.ts`、`authority-liveness.ts`、`host-factory.ts`；`packages/studio-host/src/posix-process-group.ts`；`packages/platform-win32/src/authority-lock.ts` | Windows `taskkill /t /f`、named pipe、`icacls`；POSIX 独立进程组 `kill(-pgid)`、unix socket（Linux 固定 `/tmp` + uid 隔离）、`chmod 0700/0600` + `lstat` |
| Runtime 平台表 | `packages/runtime-installer/src/runtime-platform.ts`、`scripts/target-platform.mjs` | 覆盖 `win32-{x64,arm64}`、`darwin-{arm64,x64}`、`linux-{x64,arm64}`；入口 `omp.exe` / `omp` 与 PE / Mach-O / ELF 架构校验 |
| macOS 构建预检与打包（arm64 / Intel x64） | `scripts/{mac-toolchain,pack-mac,mac-bundle,audit-mac,preload-bundle}.mjs`、`packaging/mac/*.plist` | 原生架构匹配（拒绝 Rosetta 转译与跨架构构建）、CLT、Bun ≥ 1.4.4、Rust host；`npm run pack:mac` 按目标架构产出 ad hoc 签名 `.app`、`.dmg`、`ditto` 更新 zip 并校验目标 Mach-O 架构与签名；见 `packaging/README.md` |
| macOS 整包更新 / 签名预检 / 去 quarantine | `mac-app-installer.ts`、`mac-app-swap.ts`、`chrome-app-update.ts`、`update-coordinator.ts`、`runtime-install.ts`、`platform/{code-signature,quarantine}.ts`、`packages/runtime-installer/src/installer.ts` | 按 CPU 架构匹配发布页 DMG 与 Runtime 平台，支持同版本跨架构冷启动迁移；`ditto --noqtn` + `codesign --deep --strict` + 退出后 helper 原子交换，renderer 就绪后 `confirmDesktopStartup` 提交，失败自动换回 |
| 窗口外观 / 原生菜单 / 生命周期 / 托盘 | `platform/{window-chrome,windows-snap-layout,app-menu,app-lifecycle,app-nap}.ts`、`titlebar-overlay.ts`、`window-controls{,-shared}.ts`、`native/win32-snap-layout/`、`app-menu-shared.ts`、`composition.ts`、`tray.ts`、`app-icon.ts`、`scripts/build-win32-snap-layout.mjs`、`scripts/generate-tray-template.mjs`、`apps/desktop/resources-darwin/trayTemplate*.png` | Windows 渲染层自绘三键 + Win32 N-API `HTMAXBUTTON` 原生 Snap Layouts；macOS `hidden` 红绿灯、原生菜单独占快捷键（`nativeMenuOwnsShortcuts`）、关窗藏 Dock、模板托盘图；Linux X11 保留 overlay |
| Linux 客户端 / 安装包与更新 | `host-factory.ts`、`platform/app-lifecycle.ts`、`floating-windows.ts`、`terminal-pty.ts`、`linux-appimage-installer.ts`、`linux-deb-{installer,swap}.ts`、`packaging/linux/{AppRun,omp-deb-update}`、`scripts/{preview,pack-linux,linux-bundle,audit-linux,linux-package-smoke,release-assets}.mjs`、`website/shared/{release,github-release}.ts` | Ubuntu 24.04 x64 AppImage / deb，签名 Runtime 放 `resources`；AppImage / deb 差分更新（deb 经 polkit 授权 + apt）；见 `docs/linux.md` |
| 终端 shell / 外部编辑器 / 麦克风 TCC / 钥匙串 | `terminal-pty.ts`、`external-editor.ts`、`chrome-media-access.ts`、`service-definitions.ts`；Renderer `media/microphoneAccess.tsx`、`platform.ts`、`keyboard/shortcuts.ts`、`platformCopy.ts` | macOS login shell、`/Applications` 编辑器探测、TCC 麦克风预检、safeStorage 锁定报 `SecureStorageLockedError`；Renderer 冻结 `platform` 与 `data-platform` |

macOS host 日志：`~/Library/Application Support/omp-studio/logs/host-YYYY-MM-DD.log`。

## Host 内核（改协议行为时）

| 主题 | 文件 |
| --- | --- |
| 桌面响应与进程边界 | Desktop `platform/shell-process.ts`、`remote/{pty-launch,pty-service}.ts`、`desktop-performance.ts`，Host `child-process-worker.ts`；Renderer `rendererPerformance.ts` | `scripts/host-responsiveness-probe.cjs` 提供 Windows 消息泵与独立 Host 对照实验 |
| 共享 Host / 独立 Web 工作台 | Desktop `web/{main,daemon,client,host-mode,process-lifetime,local-channel,server,control,terminals,artifacts,ipc}.ts`；Renderer `web/{WebAccess,WebAccessSettings,WebAccessContext,WebControlBar}.tsx`、`preview/webAccessPreview.ts`；验收 `apps/renderer/web-control-bar-harness.html`；`packages/transport-web`；`scripts/{bundle-web-host,stage-web-environment}.mjs`；说明 `docs/web-ui.md` |
| 局域网手机访问 | Desktop `mobile-access{,-ipc}.ts`、`mobile-certificate.ts`、`mobile-scope.ts`；`packages/transport-web`；Renderer `mobile/`、`settings/MobileAccessSettings.tsx`；说明 `docs/mobile-access.md` |
| WSL / SSH 工作位置与 Headless Host | Desktop `remote/{wsl,channel,wsl-paths,manager,ipc,shared,errors,main,host,server,transport,wire,platform,authority,deploy,file-transfer,environment-installer,install,authentication,terminal}.ts`、`apps/desktop/ssh-askpass/`；Renderer `workspaces/{ExecutionTargets,ExecutionTargetPicker,CreateProjectDialog,RemoteDirectoryPickerDialog,SshConnectionForm,SshPreparationDialog,RemoteScopeNotice,SshPasswordDialog,RemoteHostLabel,RemoteHostPill}.tsx`、`workspaces/{remoteTransport,remoteStatus,remoteHostBadge,unifiedProjects}.ts`；`scripts/{bundle-remote-host,build-ssh-askpass}.mjs`；说明 [WSL 工作区](../docs/wsl-workspaces.md)、`docs/ssh-workspaces.md`、`doc/ssh-workspace-progress.md`、[跨主机项目与连接管理](ssh-remote-project-plan.md) |
| 后台评测任务与报告 | Host `evaluation-coordinator.ts`、`evaluation-row-index.ts`；Desktop `evaluation-workspace.ts`、`host-composition.ts`（共享 `evaluationOwner`） |
| Backend 生命周期与 Runtime 启动 | Host `host-backend.ts`、`runtime-resolver.ts`、`runtime-session-controller.ts`、`runtime-process-port.ts`、`managed-runtime-acceptance.ts`（复用指纹匹配的签名版本能力验收）；Desktop `runtime-session.ts`、`runtime-pool.ts`、`single-runtime-worker.ts`、`runtime-session-{types,shared}.ts`；`packages/runtime-installer/src/file-digests.ts` |
| 桌面独占 Host、启动隔离与流控 | Desktop `web/{client,daemon,logical-view,process-lifetime}.ts`、`remote/{wire,traffic}.ts`、`platform/windows-process.ts`；Host `managed-launch.ts`、`child-process-worker.ts`、`windows-job-object.ts`；Renderer `conversationWorkspace/projectReads.ts` 的 `onAuthorityReset`；[实测和探针](studio-responsiveness-results.md) |
| Bridge / 投影 / 交互 / BTW / 确认 | Host `bridge-client.ts`、`bridge-auth.ts`、`state-projector.ts`、`runtime-projection.ts`、`interaction-adapter.ts`、`interaction-events.ts`、`btw-events.ts`、`host-confirmation.ts`；`packages/host-client-api/src/facade/runtime-events.ts` |
| 进程隔离 / 路径同一性 / 安装态 | Host `windows-job-object.ts`、`posix-process-group.ts`、`socket-paths.ts`、`workspace-path.ts`；`packages/runtime-installer/src/{installer,signed-artifact,app-payload}.ts`；Desktop `runtime-install.ts`、`payload-root.ts`、`host-composition.ts` |

## Runtime overlay（改 omp `--mode studio-host` 时）

源码在 `omp-patch/overlay/packages/coding-agent/src/studio/`。编辑 overlay 或 vendor 后用 `npm run omp:patches:regen`，不要手写 `.patch`。

| 主题 | 文件 |
| --- | --- |
| 进程入口 / 服务组装 / 监督 | `studio-host-mode.ts`、`host/{bootstrap,runtime-services,agent-adapters,task-adapters,worker-supervisor,approval-observer,session-recreate,eval-bridge}.ts`；Bridge 就绪前 `ensureOnDisk()` 固定空会话身份 |
| 队列 / 待恢复输入 / 压缩 / 标题 | `services/{runtime-queue-service,session-gui-service,queued-rich-text,session-compaction-policy,session-titles-service}.ts`、`runtime-ports.ts`；接缝 `session/agent-session.ts`、`session/queued-messages.ts` |
| Bridge 服务端 / 分发 / 领域错误 | `bridge-server.ts`、`bridge-dispatcher.ts`、`bridge-protocol.ts`、`domain-error.ts` |
| 暂停 / 模式 / Loop / Fast / Prewalk | `services/{pause-service,mode-control-service,loop-service,fast-prewalk-service,extension-modes,runtime-settings-service}.ts`、`state-projector.ts` |
| 会话树 / rewind / fork / handoff | `services/{tree-service,rewind-service,fork-service,handoff-service,session-transcript-service,conversation-live-projector}.ts`；原生接缝 `session/session-manager.ts`、`commit/selective/journal.ts`、`sdk.ts` |
| Live 语音 / BTW / TAN / OMFG | `services/{live-service,live-audio-service,btw-service,tan-service,omfg-service}.ts`；Renderer `media/{LiveAudioPane.tsx,liveCapture.ts,live-capture.worklet.js}`、`btw/`；Desktop `live-audio.ts` |
| Stats 数据库与反汇编 Worker 共用 | overlay `packages/stats/src/database-context.ts`（供原生 `packages/stats/src/{db,rollup}.ts`）；overlay `packages/coding-agent/src/disasm/studio-worker-helpers.py`（供原生 `disasm/backend.ts`） |
| 会话来源标记 / 父进程看门狗 | `session-origin.ts`、`parent-watchdog.ts`、`host/bootstrap.ts`（`OMP_STUDIO_PARENT_PID`，目前仅 macOS 传入） |

接缝补丁（改上游已有文件）：`omp-patch/patches/0001-studio-cli-entry.patch` → `0002-studio-session-runtime.patch` → `0003-studio-modes-and-pause.patch` → `0004-studio-extensibility.patch`；分组名单：`scripts/omp-seam.mjs`。

## 命令落点速查

只列常改的；完整表以 `packages/client-contract/src/operations.ts` 为准。

| 命令 / query | 主要落点 |
| --- | --- |
| `conversation.submit` / `conversation.outbox.control` | `facade.ts` → `conversation-coordinator.ts` / `delivery-journal.ts` → `turn.submit` v3 → `services/turn-submissions.ts`，重开时经 `session-archive-reader.ts` 核对 `clientSubmissionId` |
| `core.prompt` / `steer` / `followUp` / `abort` / `continue` | Composer → facade → overlay `services/session-control-service.ts` |
| `queue.enqueue` | `MessageQueueBar.tsx` → 同上 |
| `runtime.pause` / `resume` | `conversation/ActivityLine.tsx` → overlay `services/pause-service.ts` |
| `session.create` / `resume` / `drop` / `delete` | Desktop `session-commands.ts` + Host `session-catalog.ts` / `session-delete-service.ts` |
| `session.archive` / `unarchive` | Host `session-archive-service.ts` |
| `session.rewind.preview` / `execute` / `undo` | `conversation/RewindDialog.tsx`、`workbench/WorkbenchCanvas.tsx` → Desktop `session-commands.ts` → overlay `services/{runtime-view-service,rewind-service}.ts` |
| `session.fork` / `session.tree.branch` / `session.tree.navigate` | `conversation/{ForkDialog,BranchNavPill}.tsx` → Desktop `session-commands.ts` → overlay `services/{fork-service,tree-service}.ts` |
| `session.model.set` / `thinking.set` | `ComposerModelPicker.tsx` → overlay `services/model-control-service.ts` |
| `interaction.respond` / `permissions.mode.set` | `InteractionDeck.tsx` / `ComposerApprovalPicker.tsx` → Host `interaction-adapter.ts` → overlay `services/interaction-port.ts` |
| `agent.*` / `job.cancel` | `AgentHub.tsx` → overlay `services/{agent-hub-service,job-service}.ts` |
| `models.*` | `ModelConfigPage.tsx` → Host `omp-models-adapter.ts`（写 `models.yml` / `config.yml`） |
| `skills.*` / `mcp.*` / `plugins.setEnabled` | `SkillsDrawer.tsx` / `CapabilitiesPage.tsx` → Host `omp-{extensibility,mcp,mcp-probe}-adapter`；Slash 走 `App.runSlashCommand` |
| `git.*` / `github.*` | `git/` → Desktop `git-service.ts` / `github-service.ts` / `gitlab-service.ts` |
| `workspace.fileTree` / `workspace.paths.resolve` / `workspace.openPath` | `sidebar/WorkspaceTree.tsx`、`files/{fileLinks,pathResolution,fileBackend}`、`workbench/AppShell.tsx` → Desktop `workspace-files.ts` / `system-files.ts` / `omp-workspace-adapter.ts` |
| `fs.*` | `fileBrowser/fileBrowserSource.ts`、`files/fileBackend.ts` → Desktop `system-files.ts`、`file-resources.ts` |
| `canvas.projects.list` / `canvas.project.*` | `canvas/{useCanvasProjects,useCanvasSession}.ts` → Desktop `host-factory.ts`、`canvas-media.ts` → Host `canvas-projects.ts` |
| `session.transcript.readPage` / `session.telemetry.read` | Host `session-archive-reader.ts` / `session-telemetry-store.ts`；Renderer `telemetry/useViewedSessionTelemetry.ts`；归档会话回归见 `omp-patch/overlay/packages/coding-agent/test/studio-archived-session-telemetry.test.ts` |
| `btw.ask` / `abort` / `branch` | `btw/useBtwSession.ts` → overlay `services/btw-service.ts` |
| `usage.get` / `stats.dashboard` | `HomePage.tsx` / `StatisticsPage.tsx` → Host `omp-usage-adapter.ts` |
| `runtime.install` / `runtime.ensure` | `DiagnosticsPage.tsx`、`RuntimeLossBanner.tsx` → Desktop `runtime-install.ts`、`runtime-session.ts`、`host-composition.ts`、`packages/runtime-installer/src/installer.ts` |

## 不要当作产品代码

| 路径 | 原因 |
| --- | --- |
| `backup/` | 历史归档（只读，不再新增） |
| `omp-patch/vendor/oh-my-pi/` | 上游工作区；Studio 自有逻辑在 overlay，接缝在 `patches/` |
| `doc/real-conversation/`、`doc/multi-session/` | 过程计划，默认当归档 |
| `packaging/installer-shell/` | Windows 安装向导本地 Electron 预览壳，不随 Setup 打包 |
| `apps/*/dist/`、`packages/*/dist/` | 构建产物 |
| 上游 `AGENTS.md` | 上游 agent 规范，不是 Studio 地图 |

## 维护

### 流式性能与资源释放

主窗口 Renderer 退出后的退避重载、托盘唤起与人工恢复见 Desktop `renderer-recovery.ts`、`main.ts`。流式 Markdown 保留堆回归运行 `node scripts/streaming-markdown-heap.mjs`；工作台保留堆回归运行 `node scripts/startup-perf.mjs --roster-heap`（`conversation/ConvoTranscript.tsx` 按挂载期缓存行、`agents/agentDockActions.ts` 构造目录回调）。

| 功能 | 入口 | 边界 |
| --- | --- | --- |
| Host 工具增量 replay / 后台缓冲 | Host `replay-text-buffer.ts`、`conversation-coalescer.ts`、`conversation-events.ts`、`runtime-session-controller.ts` | 头截断不变；合并在 `streamSeq` 前；控制/打开为屏障；非 ASCII 保留原事件边界 |
| 可见 pane / 隐藏发布 | Renderer `conversation/{conversationViews.ts,ConversationPane.tsx,SubagentConversationPane.tsx,conversationStore.ts}`；Desktop `conversation-views.ts`、`main.ts` | 固定 chrome 方法、实际 child ID、多窗口并集；预览不登记 |
| 有界 Mermaid | `conversation/{LazyMermaid.tsx,mermaidQueue.ts,renderCache.ts}` | 20,000 单元 / 600 行 / 分数 1,500；串行、可取消、32 项 / 4 MiB 缓存 |
| 异步语法高亮 | `highlight/{HighlightedCode.tsx,pool.ts,protocol.ts,highlight.worker.ts,compute.ts}`、`conversation/markdown.tsx` | 生产默认 Worker，dev 默认原路径；源码/队列/缓存/Worker 均有界 |
| 性能数值采样 | `packages/studio-protocol/src/performance-diagnostics.ts`；Renderer `rendererPerformance.ts`、`rendererResources.ts`；Desktop `chrome-performance*.ts`、`desktop-performance.ts`；overlay `services/runtime-performance.ts` | 每 60 秒采样，门控写本地日志；不读正文、不唤醒 Runtime |
| 会话切换专项采样 | Renderer `sessionSwitchPerformance.ts`、`conversationWorkspace/{Workspace,store,hosts,client}`、`conversation/{useConversation,useConversationReading}.ts`、`apps/renderer/session-switch-perf.html`；`scripts/{build-session-switch-perf.mjs,sample-session-processes.ps1,native-session-perf.mjs,native-session-perf-seed.mjs,manual-session-switch-capture.js,capture-session-switch.ps1}` | 默认关闭，纯数值有界记录；操作见 [`docs/session-switch-performance.md`](../docs/session-switch-performance.md) |
| 性能门禁与回滚 | `scripts/{host-replay-bench.mjs,streaming-perf-gate.mjs,render-work-bench.mjs,native-visibility-smoke.cjs,compare-streaming-perf.mjs}`；Renderer `performanceOptions.ts` | 合成 fixture，输出 `outputs/perf/`；命令见 [`docs/performance.md`](../docs/performance.md) |

- 新功能落地后：在对应功能域表加一行（UI + Host/Desktop + 若有 Runtime），不再新建历史 OMP 版本节。
- 文件重命名：改这一份，不要让 `AGENTS.md` 再列路径。
- 新 query/command：先改 `packages/client-contract/src/operations.ts`，再改对应 facade 领域和实现，最后改 UI；Runtime 操作复用 Workbench 领域注册与唯一输入校验，协议镜像运行 `scripts/sync-studio-protocol.mjs`。
- 预览面：同一功能在 `preview/` 有 fixture 的，索引行里提一句，避免只改真实路径。
