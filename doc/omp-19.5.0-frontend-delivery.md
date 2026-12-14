# OMP Studio · v19.5.0 前端适配交付说明

分支：`feat/omp-19.5.0-frontend`（基于 `ef6a3c85`）。改动只在 `apps/renderer/**` 与本文件。

## 1. 结论

- F0–F6 的主干已接入真实合约（`@omp-studio/studio-protocol`、`@omp-studio/client-contract`、`@omp-studio/client`），零 shim，字段名全部取自类型定义。
- 预览、真实、`?marks=off` 三种模式互斥：真实模式只读 Runtime，读不到就空着或提示，不回退演示数据；预览按钮只改本地 UI；`marks=off` 隐藏全部演示标记。
- 旧 Runtime（< 19.5.0）：新入口隐藏；用户主动打开的页签显示「需要远端 Runtime 升级至 `v19.5.0` 及以上版本」，没有白屏、报错弹窗或死按钮。
- 门禁：selects ✓、motion ✓、renderer 构建 ✓、tsc ✓；renderer 测试的失败全部是改动前就存在的，见 §4。
- 未完成项列在 §6（Phase 2）。

## 2. 能力判定

- `client/runtimeCapabilities.ts`：`resolveRuntimeCapabilities({ version, manifest, preview })`。
  - 版本号按 `major.minor.patch` 前缀解析（`19.5.0-studio.N` 视为 19.5.0）；manifest 里有明确 grade 的能力以 grade 为准，否则按版本 ≥ 19.5.0 判定。
  - 预览模式下全部能力可用，数据来自 `preview/runtime195Preview.ts` 等 fixture。
- `client/Runtime195Context.tsx`：`Runtime195Provider` 在 AppShell 与 WorkbenchCanvas 各提供一次；`useRuntime195().has(key)`；`UpgradeNotice`；`DemoMark`。
- `PREVIEW_MODE_SWITCH_ENABLED` 保持 `false`，未新增第二套预览开关。

## 3. 文件索引（apps/renderer/src）

| 范围 | 文件 |
| --- | --- |
| F0 能力与公共件 | `client/runtimeCapabilities.ts`、`client/Runtime195Context.tsx`、`client/runtime195.css`、`client/useNow.ts`、`client/R195Dialog.tsx`、`workbench/Runtime195Surfaces.tsx`、`diagnostics/RequestDebugPanel.tsx`、`tan/*` |
| F1 能力条、任务、扩展、设置 | `workbench/SessionCapabilitiesBar.tsx`、`composer/capabilityPills.css`、`composer/MentionMenu.tsx`、`composer/mentionScopes.ts`（`@mcp:` → `@int:`）、`conversation/ConversationBackgroundJobStrip.tsx`、`conversation/JobInspector.tsx`（跟随 / 固定主任务）、`capabilities/ExtensionLayersPane.tsx`、`settings/registry/*`（删 7 增 18）、`settings/catalog.ts` |
| F2 输入与会话操作 | `composer/commands.ts`、`composer/commandFrecency.ts`、`composer/editorDom.ts`（行首斜杠）、`composer/executeSlash.ts`、`composer/ChipComposer.tsx`（Not a secret）、`composer/SecretNamePopover.tsx`、`composer/useSecretsChannel.ts`、`settings/NamedSecretsPane.tsx`、`settings/SessionSecretsList.tsx`、`conversation/MoveSessionDialog.tsx`（`/move`、`/cd`）、`conversation/LocalHandoffDialog.tsx`（`/handoff --local`）、`conversation/ConversationItemView.tsx`（skippedFallbackModels 卡片）、`conversation/RequestStallDetails.tsx` |
| F3 Work Tape 与子代理 | `conversation/WorkTapeDetailsView.tsx`、`conversation/workTape.css`、`conversation/ToolBody.tsx`、`agents/SubagentRuntime195.tsx`、`agents/AgentDetailPanel.tsx`、`agents/AgentRosterPanel.tsx` |
| F4 分支与回退 | `conversation/rewind/branchModel.ts`、`BranchTree.tsx`、`BranchCompare.tsx`、`RewindOptionsPanel.tsx`、`BranchMapDialog.tsx`、`branchMap.css`；`workbench/WorkbenchCanvas.tsx`（Alt+B、`/tree`）；`history/HistoryBranchFold.tsx`、`HistoryPage.tsx`；`SessionImportPanel.tsx`（agy 页签） |
| F5 模型与诊断 | `models/ModelFrontierChart.tsx`（x = (3×input + output)/4，对数；y = intelligenceScore；帕累托前沿）、`ModelConfigPage.tsx`（供应商页折叠区）、`models/modelPresentation.tsx`（选择器里的智能分小标，作为轻入口）、`models/config/ProviderControls.tsx`（定价未知 / Pricing unknown）、`diagnostics/PerfDiagnosticsPane.tsx`（`diagnostics.perf.read/export`、`/perf [days]`）、`DiagnosticsPage.tsx` |
| F6 预览与验收 | `preview/runtime195Preview.ts`、`preview/agentDockPreview.ts`、`preview/modelConfigFixtures.ts`、`preview/fixtures.ts`、`preview/runtimeUpgradeFixtures.ts`、`test/surface195Harness.tsx`、`test/runtime-migration-harness.tsx` |
| 文案 | `i18n/locales/zh.ts`、`i18n/locales/en.ts`（`r195.*`，中英各 305 条） |

## 4. 门禁与测试

| 命令 | 结果 |
| --- | --- |
| `npm run check:selects` | 通过 |
| `npm run check:motion` | 通过 |
| `npx tsc --noEmit -p apps/renderer/tsconfig.app.json` | 通过 |
| `npm run build -w @omp-studio/renderer` | 通过（只有既有的大 chunk 警告） |
| `npm run check -- --only renderer` | 各包构建通过；`test:renderer` 609 个用例全部通过，5 个测试文件无法加载（见下） |
| 新增单测 | `commandFrecency`（5）、`lineSlash`（4）、`branchModel`（3）、`ModelFrontierChart`（2），全部通过 |

改动前就存在的失败（在 `ef6a3c85` 上复现过）：

- `packages/testkit` 的 `suite.js` 导入 `node:test`，Vite 无法在浏览器环境打包，导致引用 testkit 的测试文件整体加载失败：`App.dockRegion`、`App.modelSelection`、`conversationWorkspace/PersistentWorkbenchShell`、`Workspace.integration`、`residency`，以及全量运行时的 `ComposerModelPicker`、`AdvancedSampling`、secrets、`sessionReference*`、`AgentDetailPanel`、`RewindFork` 等。修复需要改 `packages/**`，本任务无权改动。
- `settings/SettingsSecondBatch.test.tsx` 2 例：测试按同步旧表读取设置行，预览走异步新注册表，选项文案不同。基线上该文件因合约类型错误连加载都失败。

全量 `npx vitest run`（apps/renderer）：393 个测试文件，2831 个用例。修完本分支引入的 2 处（性能面板「导出」按钮与诊断页重名、`request-debug` 未登记到工具菜单分组）后，剩余失败与基线逐一对照：

- 34 个文件加载失败：同上，`node:test` 无法打包（testkit）。
- 13 个用例失败，在 `ef6a3c85` 上同样失败：`ExplorerTree`（2）、`btw/BtwDraft`、`capabilities/RuntimeCatalogPanes`、`conversation/ChangeFileIcons`、`conversation/SessionChanges`、`fileBrowser/FileBrowserPanel`、`media/microphoneAccess`。
- `RuntimeSettings`（3）与 `SettingsSecondBatch`（2）：基线上因 `settings/catalog.ts` 读不到定义而整文件加载失败；现在能加载，暴露出测试期望的旧文案（如「自动修复编辑」）与注册表文案（「自动修复解析回归」）不一致，该文案在基线的 `runtimeSettingLocales.ts` 里就是如此，不是本次改动造成。I1 同步真实 `orderedSettings()` 时一并处理。

## 5. 验收页 `?surface=195`

`apps/renderer/runtime-migration-harness.html?surface=195`

- `&preview=1` 读 fixture；不带时用类型化合约客户端（contract fixture），即真实模式的数据路径。
- `&marks=off` 隐藏演示标记与模式说明。
- `&lang=en` 以英文启动；左上角按钮页内切换中英，草稿、展开状态与打开的对话框保持不变。
- `&runtime=old`（或页内复选框，仅真实模式）模拟 19.2.0：各区显示升级提示。
- 截图核对：1280×900 中英各一组；760×900 英文 `scrollWidth === clientWidth`（零横向溢出）；分支图窄屏抽屉；`marks=off` 下页面无「演示 / Demo」字样；旧 Runtime 各区只有升级提示。

## 6. Phase 2（本次未做）

- 侧栏（AppSidebar）的分支折叠；History 已完成。
- F1：`proc://` 链接、活动计数只算 agent、压缩方式与冷标记、PromptCache 5 分钟 TTL / keepaliveActive 展示、能力下拉复拍。
- F2：Ask 升级（图片 chip、视频路径、流式 askPreview、Ctrl+O 折叠、Swipe Deck 键位、点状预览、表格行标签）、`continueShortcuts`、`stepSummaries`、流式图片并排、Backspace 删除模式 chip、`/loop` draftHold。
- F5：Google AI Ultra、MediaWorkbench（Nano Banana 3、`compat.extraBody`、`fallbackImageCountBudget`）、WebSearch providerChoice / exa.searchMode、turnLatency 提示、JsonTree 紧凑模式、新图表类型（calendar、scorecard、treemap、scatter、sankey）、dumpRefusals 等设置。

## 7. 环境说明

- 云端沙箱没有拉取上游 v19.5.0 源码；`omp-patch/vendor/oh-my-pi` 未改动、未暂存、未提交。全部对接以仓库内 `packages/**` 的合约类型为准。
- `npm ci` 时沙箱网络拒绝 `cdn.sheetjs.com`，本地临时装了 npm 上的 `xlsx@0.18.5` 以便构建；`package.json` 与 lockfile 均未改动。
