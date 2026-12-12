# Host 组装、Studio Bridge 与多目标架构

本文是 [架构总览](../architecture.md) 的后端与运行时专题，详细说明 Host 组装顺序、Studio Bridge 一致性模型、多目标（Local / SSH / WSL 2 / Web）边界与 Runtime Overlay/Seam 约束。

---

## 1. 桌面端与共享 Host 组装顺序

Electron 主进程按严格的单向组装链初始化，禁止跨层循环引用：

```text
apps/desktop/src/host-factory.ts        # 平台原语（AuthorityLock / PrivateEndpoint / PlatformPort / 路径）
  → apps/desktop/src/host-composition.ts # 组装 Host 自有服务（Git / 文件 / 归档 / 模型 / 评测 / 会话目录）
  → apps/desktop/src/composition.ts      # 组装窗口、IPC 路由、独立壳桥与延迟传输（deferred-transport）
  → apps/desktop/src/main.ts             # 应用生命周期、单实例、托盘与首窗启动
```

- **并行启动与延迟传输**：主窗口与 Host 并行初始化（`deferred-transport.ts`），后台 Runtime 初始化与维护任务由 `runtime-startup.ts` 串行持有，不阻塞首屏渲染。
- **Authority Lock 与私有 Endpoint**：
  - 锁文件采用原子独占创建（`wx`）；进程存活探测使用进程生命周期独占的 Named Pipe（Windows）或 Unix Socket（POSIX，Linux 固定 `/tmp` + uid 隔离）。
  - 崩溃残留的锁可被新实例安全接管；存活实例严格失败关闭（Fail-Closed）。
  - Windows 私有 endpoint 经 `whoami` SID + `icacls` 设当前用户独占 ACL；POSIX 强制 `chmod 0700/0600` 与 `lstat` 校验。
- **共享 Host 模式**：默认由桌面进程托管 Host（隐藏托盘保活、彻底退出时停止）；当先用 `omp-studio-web start` 启动或已配对浏览器/开启局域网监听时，Host 作为独立后台进程运行，桌面退出后仍继续服务。

---

## 2. Product Facade 领域分发

`packages/host-client-api/src/facade.ts` 是所有客户端请求的统一入口，内部按领域拆分为独立模块，避免单文件膨胀：

| 模块 | 职责 |
|---|---|
| `facade/shared.ts` | `CommandRegistry`、信封校验、统一错误转换、`rejectPrivateOperationFields` |
| `facade/runtime.ts` | 转发至 Runtime Bridge 的会话控制、模式、设置、MCP、子代理等 |
| `facade/runtime-events.ts` | 订阅管理与事件扇出（IPC 层按每帧最多 64 个 `subscriptionIds` 分片） |
| `facade/runtime-diagnostics.ts` | Runtime 诊断、探针与运行状态聚合 |
| `facade/history.ts` | 会话目录、归档读取、分叉树与会话删除 |
| `facade/models.ts` | `models.yml`、供应商发现、账户与用量统计 |
| `facade/workspace.ts` | 工作区注册/移动、文件树、系统文件、Git / GitHub / GitLab |
| `facade/evaluations.ts` | 评测工作区、基准测试、Ratchet 与批量评审 |

---

## 3. Studio Bridge 协议与一致性状态机

### 3.1 认证握手与 Epoch

1. Host 启动 `omp --mode studio-host`，传入 `--bridge-runtime-epoch`（单调递增正整数）与一次性 token 文件路径。
2. Runtime 启动后原子认领并删除 token 文件，在 pre-epoch `0` 仅接受长度前缀 `hello` 帧。
3. 握手返回绑定到进程稳定身份的 challenge proof、能力清单哈希（含 stable/limited 分级与限制文案）及上游 commit。
4. 握手成功后必须先完成 `runtime.snapshot` 同步，TUI/交互入口才会放行；重连要求同一身份与 epoch，且强制重新拉取快照。

### 3.2 命令生命周期与 `outcome_unknown`

```mermaid
stateDiagram-v2
  [*] --> Submitted: Client 发送 command
  Submitted --> Accepted: Runtime 返回 accepted receipt
  Submitted --> Rejected: 校验失败 / 权限拒绝 (幂等重放)
  Accepted --> Succeeded: 收到终态 succeeded receipt
  Accepted --> Failed: 收到终态 failed receipt
  Accepted --> OutcomeUnknown: Bridge 断开 / Runtime 退出 (封存旧 epoch)
  OutcomeUnknown --> [*]: 用户核对实际状态后重试
```

- **核心约束**：`accepted` 绝不等于成功；Host 维护 `command-ledger.ts` 与 `receipt-registry.ts`，重连时用快照中的 receipt-tail 对账。
- **事件连续性**：Host 保留 Runtime 的 `stateVersion` 与 `eventSeq`，检测到缺口时不重编号，直接退回 `snapshot-required` 重新对齐。
- **交互与仲裁**：Runtime 侧 `command-arbiter.ts` 串行化互斥命令；`Remote InteractionPort` 与暂停服务均采用单调 generation / `pauseEpoch` 围栏，防止过期审批回写。

### 3.3 流式投影与非破坏性分叉

- **无损合流**：`conversation-live-projector.ts` 对高频文本（16ms / 64 字）与工具输出（16ms / 4 KiB）合流并维持同步背压。
- **分叉与 Secret 交接**：`session.fork` 不中断原流式会话；已授权的临时 Secret 通过认证私有帧 `studio.forkGrants` 一次性内存交接（上限 32 份 / 256 KiB / 60s，绝不落盘）。

---

## 4. 多目标（Local / SSH / WSL 2 / Web）一致性

- **执行目标抽象**：会话历史、工作区、分叉树状态与系统文件操作均按 `(targetId, workspaceId)` 隔离，离线支持原位重连。
- **文件系统边界**：
  - 工作区文件（`workspace.file.*`）强制路径包含性校验，阻止穿越与 NUL 注入。
  - 全机文件浏览（`fs.*`）由本机与 SSH 共用的 `system-files.ts` 执行校验；`omp-file:` 资源租约携带来源与目标主机标识。
- **Web 控制权围栏**：多设备连接同一共享 Host 时，写操作受 Host 控制版本号围栏保护；另一端接管时，当前端保留草稿并降级为只读查看，后台任务与 PTY Shell 继续运行。

---

## 5. Runtime Overlay 与 Seam 补丁边界

`omp-patch/` 严格按文件归属分两层，避免升级上游 `oh-my-pi` 时产生灾难性冲突：

- **Overlay（`omp-patch/overlay/`）**：Studio 自有源码（`packages/coding-agent/src/studio/**`），上游不存在，按普通代码维护。协议镜像由 `scripts/sync-studio-protocol.mjs` 同步至 `studio/generated/`。
- **Seam（`omp-patch/patches/0001..0004-*.patch`）**：仅对上游已有文件的最小接缝改动，分组权威名单在 `scripts/omp-seam.mjs`。
- **反向导入冻结**：上游生产源码对 `studio/` 的导入被 `scripts/architecture.test.mjs` 冻结在 `COMPOSITION_ROOT_STUDIO_IMPORTS`（仅 `cli.ts`、`main.ts`、`sdk.ts` 三个组合根），禁止在深层上游业务代码里反向依赖 `studio/`。
