# 开发者扩展指南

本指南提供在 OMP Studio 中端到端新增常见能力的标准路径。开始修改前，请先阅读 [架构总览](architecture.md) 与 [`doc/feature-index.md`](../doc/feature-index.md) 定位所属模块。

---

## 1. 新增一条 Query 或 Command

先决定该能力归属 **Host 自有服务** 还是 **Runtime Bridge**：

- **冷态（未启动 Runtime）也必须可用，或属于本机磁盘 / Git / 终端 / 浏览器 / 窗口能力** → 走 **Host 自有服务**。
- **需要读写 `AgentSession`、工具审批、模式、子代理或原生 Runtime 配置** → 走 **Runtime Bridge**。

### 路径 A：走 Runtime Bridge（需要改 overlay）

1. **定义契约类型（`packages/studio-protocol`）**
   - 在 `packages/studio-protocol/src/contracts/` 新增或更新对应领域文件，导出请求/响应类型与 `kind` 常量。
   - 在 `packages/studio-protocol/src/contracts/commands.ts` 登记新的 Runtime 命令 `kind`。
   - **不要**在 `contracts/` 中添加重复的参数校验器（`scripts/architecture.test.mjs` 会拦截非白名单的 `throw`）。
2. **同步协议镜像到 overlay**
   - 运行 `node scripts/sync-studio-protocol.mjs`，将协议镜像更新至 `omp-patch/overlay/packages/coding-agent/src/studio/generated/`。
3. **在 overlay 实现并做唯一输入校验**
   - 在 `omp-patch/overlay/packages/coding-agent/src/studio/` 的对应 `*-protocol.ts` 或 `bridge-protocol.ts` 做**唯一一次**输入校验。
   - 在 `services/*.ts` 实现业务逻辑，并在 `workbench-service.ts` 或对应入口接入分发。
   - 如需修改上游文件，先在 `scripts/omp-seam.mjs` 登记归属分组，再用 `npm run omp:overlay:apply` → 编辑 → `npm run omp:patches:regen` 生成接缝补丁（禁止手改 `.patch`）。
4. **暴露到客户端契约（`packages/client-contract`）**
   - 在 `packages/client-contract/src/operations.ts` 声明 Renderer 可见的 `query` 或 `command` 名称与载荷类型。
5. **在 Facade 转发（`packages/host-client-api`）**
   - 在 `packages/host-client-api/src/facade/` 对应领域文件（`runtime.ts` / `history.ts` / `models.ts` / `workspace.ts` / `evaluations.ts`）注册分发，转发给 Runtime Bridge。
   - 不要在 Facade 或 Desktop 重复校验参数，也不要写 `validate*Result` / `validate*Event` 输出校验器。
6. **在 Renderer 调用（`apps/renderer`）**
   - 通过 `@omp-studio/client` 的 `StudioClient` 发起 `query` / `command`。

### 路径 B：走 Host 自有服务（不改 Runtime）

1. 在 `packages/client-contract/src/operations.ts` 声明新的 `query` / `command`。
2. 在 `packages/studio-host/src/` 或 `apps/desktop/src/` 实现服务，并在**该执行服务内部**完成路径越界、参数安全等校验。
3. 在 `apps/desktop/src/host-composition.ts` 将服务注入 Facade，在 `packages/host-client-api/src/facade/` 注册路由。
4. 在 `apps/renderer` 调用。

---

## 2. 新增一个 Dock 工具面板

1. **注册面板定义**：在 `apps/renderer/src/panels/registry.ts` 的 `WORKBENCH_PANELS` 中添加 `PanelDefinition`（指定 `id`、`title`、`icon`、可选 `chatCompatible`、`meter`、默认高度等），并在 `PANEL_ZH_LABELS` 补齐中文标题。
2. **接入工具分类菜单**：按需在 `apps/renderer/src/dock/toolGroups.ts` 归类，使其出现在停靠启动器与右键菜单中。
3. **挂载面板内容**：在面板渲染入口注册组件，并用 `usePreviewMode()`（`apps/renderer/src/preview/PreviewContext.tsx`）同时接通两套读数据：
   - `preview === true`：渲染 `apps/renderer/src/preview/` 中的静态演示 fixture（`marks === false` 时隐藏演示标记）。
   - `preview === false`：仅渲染 Host 真值或诚实空态，**禁止空态回退到 mock**。
4. **遵循 UI 与动效规范**：
   - 普通单选下拉统一使用 `AppSelect`（由 `scripts/check-renderer-selects.mjs` 守护）。
   - 动效仅使用 `styles/tokens.css` 与 `styles/motion.css` 中的 token 与模式，不写字面时长或裸曲线（由 `scripts/check-renderer-motion.mjs` 守护）。
   - 宽窄自适应优先使用 `layout/useWideLayout.ts` 或容器查询。

---

## 3. 新增统一设置项

- **应用本地偏好**（仅保存在当前设备，如外观、布局、通知）：在 `apps/renderer/src/settings/appSettings.ts` 与 `LocalSettings.tsx` 接入。
- **Runtime 运行设置**：统一走 `apps/renderer/src/settings/registry/`（`SettingsRegistryPane`、`domainMapping`、`featureDefinitions`、`localeOverrides`、`optionLabels`），并在 `settingsRegistryPreview.ts` 补齐预览数据。不要再按 Runtime 版本号新建 `runtime*.ts` 文件。

---

## 4. 国际化与预览自检

每次新增或修改用户可见界面时：

1. 同一次变更补齐**中文与英文**文案（包括空态、错误提示、禁用原因、placeholder、tooltip、ARIA 标签）。
2. 组件通过 `useI18n()` 读取当前语言，避免模块加载时固化文案；缓存需按语言隔离或切换时失效。
3. 在同一已挂载页面验证 `zh → en → zh` 实时切换，确认不清空草稿、不重置用户状态。详见 [国际化指南](localization.md)。

---

## 5. 验证命令

按改动范围选择最小必要检查切片（详见 [开发循环](development.md)）：

```powershell
npm run check -- --fast                # 架构规则 + 选择器 + 动效 + 增量编译
npm run check -- --only <package>      # 仅编译该包依赖闭包并跑核心测试
npm run check -- --only renderer       # 渲染层核心测试（含 i18n）
npm run check                          # 全量核心门禁
npm run omp:verify:patches             # 改动了 omp-patch/ 时运行
```
