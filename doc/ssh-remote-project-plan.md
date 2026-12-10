# Issue #57 实现计划：统一多目标项目模型、SSH/WSL 直连创建项目与全链路远程主机徽标

> 对应 Issue：[#57 在“新建或打开项目”中直接通过 SSH 打开远程项目，并标识远程主机](https://github.com/the-snowpear/omp-studio/issues/57)  
> 分工说明：本计划覆盖 **Renderer 前端架构与页面**（阶段 B–E，先落地，并通过向后兼容的扩展契约与预览双轨数据独立可运行/可验收）以及 **Desktop 端持久化与协议补齐**（阶段 A，交由桌面端协作者按本计划与契约接入）。

---

## 1. 产品与架构决策

| 决策维度 | 方案 |
|---|---|
| **侧栏项目模型** | **统一项目列表**：侧栏「项目与对话」、顶栏项目菜单、Composer 项目菜单统一展示本机、SSH 与 WSL 项目，无需再经「此计算机」切换才能看到远程项目。 |
| **离线持久化与点击重连** | 本机记住已打开的远程项目元数据（`workspaceId`、`name`、`root`、`lastOpenedAt`、所属 `profileId`），重启或断线后仍在侧栏可见并带离线态徽标；点击离线项目或「新建对话」自动触发 SSH/WSL 连接并恢复项目与历史会话；离线项目支持「从侧栏移除」清理本地记录。 |
| **创建项目入口升级** | 将现有「创建项目」弹窗（侧栏 `+`、应用菜单「新建项目」、Composer 项目菜单共用）重构升级为独立组件 `CreateProjectDialog`，内置分段切换：**本机** / **SSH 远程** / **WSL**（Windows 下显示）。SSH 分段支持选已有连接或内联新建连接 → 连接/密码/环境准备 → 浏览或输入远端绝对目录 → 选填项目名 → 创建并打开。 |
| **主机药丸徽标与视觉区分** | **SSH** 使用紫色药丸徽标 + 服务器图标，**WSL** 使用蓝灰/靛青区分色药丸 + 分层图标；全链路覆盖：顶栏面包屑、独立/浮动对话窗口标题栏、窗口标签与最小化胶囊、侧栏远程项目行（子会话行不重复显示）；移除顶栏/浮动标题栏冗余的纯文本 `· connection` 后缀。 |
| **状态动效与交互** | 连接/恢复/同步/等待确认：辉光脉冲动效（集中于 `styles/motion.css`，`L1`/减弱动效自动静帧）；已连接：静态紫色/靛青；响应迟缓：琥珀脉冲；断开/失败：克制灰红离线态。悬停显示脱敏后的完整目标（如 `user@host:port`）与状态；顶栏与窗口标题栏点击徽标弹出**轻量连接控制卡**（查看详情、联网出口、一键重连/取消恢复/断开/导入 Runtime）；侧栏徽标仅展示与悬停提示。 |
| **存量组件收口** | 抽取共享的 `SshConnectionForm` 与 `RemoteDirectoryBrowser` 供 `CreateProjectDialog` 与 `ExecutionTargetPicker` 复用；工作台路由下已连接且健康时由顶栏紫色徽标取代冗余的 `.remote-scope-label` 静态条，保留恢复/降级/断线/Host 重启横幅与二级页位置提示。 |
| **失败隔离与安全底线** | SSH/WSL 连接、部署或目录注册失败时留在明确错误态，**严禁悄悄回落到本机**；标题、徽标、Tooltip、本地项目缓存与日志中**严禁泄露密码、私钥、askpass 票据或远端 token**。 |

---

## 2. 前后端契约（Desktop ↔ Renderer 交接接口）

Renderer 侧通过向后兼容的类型扩展（`apps/renderer/src/workspaces/remoteContract.ts`）消费以下 Desktop 扩展能力；在 Desktop 端补齐前，Renderer 会在 `localStorage` 中做临时书签镜像作为兜底，待 Desktop 端返回 `profile.workspaces` 后自动以 Desktop 主进程磁盘存储为准。

### 2.1 新增数据结构（`apps/desktop/src/remote/shared.ts`）

```ts
export interface RemoteWorkspaceBookmark {
  workspaceId: string;
  name: string;
  root: string;
  lastOpenedAt?: string;
}

export interface RemoteConnectionProfile {
  // ...既有字段保持不变
  /** 本机记住的该远端主机已打开项目元数据（不含任何凭据）。 */
  workspaces?: RemoteWorkspaceBookmark[];
}
```

### 2.2 `REMOTE_CHANNELS` 与 `RemoteApi` 扩展

```ts
export const REMOTE_CHANNELS = {
  // ...既有通道保持不变
  forgetWorkspace: "omp-studio:remote:forget-workspace",
} as const;

export interface RemoteApi {
  // ...既有方法保持不变
  /** 第三参数 name 可选：用户自定义项目显示名，留空由远端按目录名生成。 */
  register(id: string, path: string, name?: string): Promise<WorkspaceListReadModel>;
  /** 离线或在线从本机配置中遗忘某个远程项目书签（不触碰远端磁盘，仅移除侧栏本地记忆）。 */
  forgetWorkspace?(id: string, workspaceId: string): Promise<void>;
}
```

### 2.3 Desktop 端待实现清单（阶段 A）

1. **`apps/desktop/src/remote/shared.ts`**：增加 `RemoteWorkspaceBookmark`、`RemoteConnectionProfile.workspaces?`、`REMOTE_CHANNELS.forgetWorkspace`、`RemoteApi.register(id, path, name?)`、`RemoteApi.forgetWorkspace?(id, workspaceId)`。
2. **`apps/desktop/src/remote/host.ts` / `server.ts` / `transport.ts`**：
   - `workspace.register` 支持可选 `name?: string`（校验为非空字符串、长度 ≤ 80，否则忽略）；`host.registerWorkspace(path, name)` 调用 `registry.upsertByPath(path, name?.trim() || undefined, undefined, false)`。旧版远端 Host 自动忽略额外字段保持兼容。
3. **`apps/desktop/src/remote/manager.ts`**：
   - `save()` 保留旧 profile 上的 `workspaces`（仅在 `sameTarget` 时保留）；`#load()` 宽容解析旧配置中无 `workspaces` 的条目并过滤非法项，严禁持久化任何密码/私钥字段。
   - 新增 `syncWorkspaces(id: string, model: WorkspaceListReadModel): Promise<void>` 与 `forgetWorkspace(id: string, workspaceId: string): Promise<void>`：
     - 在 `register`、`bootstrap`、`workspaces.list` 查询返回或远端 `workspace.remove` 成功后，同步更新 `profile.workspaces` 并持久化、触发 `this.#changed()`。
     - `forgetWorkspace(id, workspaceId)` 允许在离线态调用（不要求 `connected`），从 `profile.workspaces` 中移除匹配项并落盘、触发 `this.#changed()`。
4. **`apps/desktop/src/remote/ipc.ts` & `apps/desktop/src/preload.ts`**：
   - `REMOTE_CHANNELS.register` 接收 `(id, path, name?)`，转发给 `transport.registerWorkspace(path, name)` 并在返回后调用 `manager.syncWorkspaces(id, result)` 与 `manager.rememberDirectory(id, path)`。
   - `REMOTE_CHANNELS.forgetWorkspace` 校验 `id`、`workspaceId` 后调用 `manager.forgetWorkspace(id, workspaceId)`。
   - 在 `REMOTE_CHANNELS.query`（`workspaces.list`）与 `REMOTE_CHANNELS.command`（`workspace.remove` / `workspace.open` / `workspace.move`）成功回执或事件刷新时按需同步 `profile.workspaces`，保证在线移除/重命名/移动目录后本地书签实时一致。
   - `preload.ts` 暴露 `register: (id, path, name) => ipcRenderer.invoke(REMOTE_CHANNELS.register, id, path, name)` 与 `forgetWorkspace: (id, workspaceId) => ipcRenderer.invoke(REMOTE_CHANNELS.forgetWorkspace, id, workspaceId)`。

---

## 3. Renderer 前端架构与模块清单（阶段 B–E）

### 3.1 共享远程契约与徽标系统
- `apps/renderer/src/workspaces/remoteContract.ts`：向后兼容的 `RemoteWorkspaceBookmark`、`ExtendedRemoteConnectionProfile`、`ExtendedRemoteApi` 类型与本地兜底书签存储（仅存非敏感元数据；Desktop 返回 `profile.workspaces` 时自动优先采用 Desktop 真值；预览模式永不落盘）。
- `apps/renderer/src/workspaces/remoteHostBadge.ts`：
  - `formatSafeSshTarget(profile)`：脱敏格式化 `user@host:port` / `host` / `WSL · distro`，绝不输出凭据。
  - `resolveRemoteBadgeState(status)`：映射 `connected` / `pulsing` / `degraded` / `offline`。
  - `buildRemoteBadgeTooltip(profile, status, zh)`：生成完整悬停提示文案。
- `apps/renderer/src/workspaces/RemoteHostPill.tsx`：
  - 支持 `size="default" | "compact"`、`interactive` 开关（顶栏/窗口标题栏点击弹出轻量连接控制卡 Popover，侧栏/窗口标签/最小化胶囊只展示与悬停）。
  - 连接控制卡支持：重连 / 取消恢复 / 重新同步 / 重新检查远端网络 / 导入签名 Runtime / 选择远端目录 / 断开（不停止任务）。
- `apps/renderer/src/styles/motion.css` & `apps/renderer/src/workspaces/ssh.css`：
  - 集中定义 `@keyframes omp-remote-glow` 与 `:root[data-perf-tier~="L1"]` 静帧回退，遵守 `check-renderer-motion.mjs`。

### 3.2 共享远端连接表单与目录浏览器
- `apps/renderer/src/workspaces/SshConnectionForm.tsx`：从 `ExecutionTargetPicker.tsx` 抽出完整 SSH 表单（主机、端口、用户名、名称、认证方式分段、高级设置折叠区）。
- `apps/renderer/src/workspaces/RemoteDirectoryBrowser.tsx`：从 `ExecutionTargetPicker.tsx` 抽出远端目录浏览器（上一级、绝对路径输入、前往、子目录列表、WSL `/mnt/*` 警告）。
- `apps/renderer/src/workspaces/ExecutionTargetPicker.tsx`：重构复用以上两个组件，消除重复代码。

### 3.3 升级版「创建项目」弹窗
- `apps/renderer/src/workspaces/CreateProjectDialog.tsx`：
  - 统一承载「本机 / SSH 远程 / WSL（Windows）」三段切换与项目名输入框。
  - SSH 分段：选择已有连接（带状态药丸、脱敏目标、上次目录）或内联新建 SSH 连接 → 自动复用 `SshPasswordDialog` / `SshPreparationDialog` 连接 → 内嵌 `RemoteDirectoryBrowser` 选远端绝对目录 → 调用 `api.register(id, path, customName)` 并定向打开 `{ targetId, workspaceId }`。
  - WSL 分段：列出可用 WSL 2 发行版 → `ensureWsl` + `connect` → 内嵌目录浏览器 → 注册并打开。
  - 失败时清晰报错，严禁回落本机。
  - 预览模式下全流程可交互演示，遵守 `marks === false`。

### 3.4 统一多目标项目列表与全链路集成
- `apps/renderer/src/workspaces/unifiedProjects.ts`：
  - 统一项目标识 `unifiedProjectKey(targetId, workspaceId)` 与 `UnifiedProjectItem` 投影（合并本机 `workspaces` + 所有已连接远端 live catalog + 离线书签）。
  - 稳定排序（按显示名排序，切换不跳动）。
- `apps/renderer/src/workspaces/ExecutionTargets.tsx`：
  - 维护跨目标 `catalogs` 缓存（本机 + 已连接远端 `workspaces.list`），暴露 `catalogs`、`rememberWorkspace`、`forgetRemoteWorkspace`、`openRemoteWorkspace` 等统一动作。
- `apps/renderer/src/sidebar/AppSidebar.tsx`、`apps/renderer/src/workbench/AppShell.tsx`：
  - 统一渲染本机 + SSH + WSL 项目列表；远程/WSL 项目行带紧凑 `RemoteHostPill`；
  - 跨主机点击直接切入或按需连接（点击离线项目自动触发连接并恢复项目/历史，展示连接态反馈，失败绝不切回本机）；
  - 离线远程项目展开显示连接提示，右键/`⋯` 菜单支持「连接并打开」「从侧栏移除」。
- `apps/renderer/src/workbench/AppTopbar.tsx`、`apps/renderer/src/conversationWorkspace/{Header,Tabs,hosts,Workspace}.tsx`、`apps/renderer/src/workbench/WorkbenchCanvas.tsx`、`apps/renderer/src/workspaces/RemoteScopeNotice.tsx`：
  - 顶栏面包屑、独立/浮动对话窗口标题栏接入可点击 `RemoteHostPill`；
  - 窗口标签与最小化胶囊接入紧凑 `RemoteHostPill`；
  - 顶栏与 Composer 项目切换菜单升级为统一项目列表；
  - 工作台正常已连接时 `RemoteScopeNotice` 隐藏冗余静态 `.remote-scope-label`，保留异常/恢复/重启横幅与二级页提示。

### 3.5 国际化与预览模式
- `apps/renderer/src/i18n/locales/{zh,en}.ts`：完整中英双语键，支持同页 `zh → en → zh` 无损热切。
- `apps/renderer/src/preview/fixtures.ts`：在预览项目列表中加入演示 SSH（含已连接与恢复中/离线态）及 WSL 项目，双轨覆盖 `?preview=1` 与 `?preview=1&marks=off`。

---

## 4. 验证门禁

- 前端：`node .tools/build-cache/run.cjs npm run check -- --only renderer` + 新增组件行为单测（`RemoteHostPill`、`CreateProjectDialog`、`unifiedProjects`、`i18n`）。
- 桌面端补齐后：`node .tools/build-cache/run.cjs npm run check -- --only desktop`、`node .tools/build-cache/run.cjs npm run check -- --production`、以及真机 SSH 连接/断线/恢复/重连验收。
