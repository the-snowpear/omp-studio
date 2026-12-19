# Host 组装、Studio Bridge 与多目标架构

本文是 [架构总览](../architecture.md) 的后端与运行时专题，详细说明 Host 组装顺序、Studio Bridge 一致性模型、多目标（Local / SSH / WSL 2 / Web）边界与 Runtime Overlay/Seam 约束。

---

## 1. 桌面端与共享 Host 组装顺序

桌面窗口和 Host 分开启动。主进程负责应用生命周期、窗口、IPC 和系统通知，独立的 Host 进程持有业务服务与 Runtime 连接。

```text
Electron Main   main.ts → composition.ts → web/client.ts
                                      ↓ 本机认证通道
Host 进程       web/daemon.ts → host-factory.ts → host-composition.ts → Facade
```

- **启动与重连**　[桌面客户端](../../apps/desktop/src/web/client.ts) 优先连接可复用的同版本实例，需要新进程时通过启动线程创建。普通断管先判断进程与权威身份，避免产生第二个写入者。[响应验收记录](conversations/studio-responsiveness-results.md) 说明独占、共享和崩溃恢复的验证范围。
- **Authority Lock 与私有 Endpoint**：
  - 锁文件采用原子独占创建（`wx`）；进程存活探测使用进程生命周期独占的 Named Pipe（Windows）或 Unix Socket（POSIX，Linux 固定 `/tmp` + uid 隔离）。
  - 崩溃残留的锁可被新实例安全接管；存活实例严格失败关闭（Fail-Closed）。
  - Windows 私有 endpoint 经 `whoami` SID + `icacls` 设当前用户独占 ACL；POSIX 强制 `chmod 0700/0600` 与 `lstat` 校验。
- **独占与共享**　桌面默认独占 Host，隐藏至托盘时保留，彻底退出时停止。生成配对码、启用局域网或通过 CLI 启动共享服务时，沿用同一可共享的 Host。切到共享模式后，桌面退出仍可继续服务。详见 [Web 工作台](../web-ui.md)。

---

## 2. Product Facade 领域分发

`packages/host-client-api/src/facade.ts` 是所有客户端请求的统一入口，内部按领域拆分为独立模块，避免单文件膨胀：

| 模块 | 职责 |
|---|---|
| `facade/shared.ts` | `CommandRegistry`、信封校验、统一错误转换、`rejectPrivateOperationFields` |
| `facade/runtime.ts` | 转发至 Runtime Bridge 的会话控制、模式、设置、MCP、子代理等 |
| `facade/runtime-events.ts` | 订阅管理与事件扇出（IPC 层按每帧最多 64 个 `subscriptionIds` 分片） |
| `facade/runtime-diagnostics.ts` | Runtime 诊断、探针与运行状态聚合 |
| `facade/history.ts` | [目录索引、修订与推送](conversations/README.md#directory)、归档读取、分叉树与会话删除 |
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

<a id="large-replies"></a>

#### 大回执与重连

单帧上限仍为 1 MiB。Runtime 在认证握手中声明 `bridge.replyParts` 后，Host 才会在 `runtime.snapshot` 中请求分块。能放进一帧的回执沿用原格式。较大的回执按原始 UTF-8 字节拆为 512 KiB 的片段并连续发送，最后一片可以更短。Host 按同一连接、运行时代次、帧 ID 和字节偏移重组，单次重组最多 96 MiB。此限制只适用于本段 Bridge，远端传输仍受各自的上限约束。

重连快照携带命令终态供账本核对，省去结果正文和图片。Runtime 保留可重放的回执。超过 512 KiB 的回执共用 96 MiB 缓存，超出后先释放最早的正文。在幂等记录保留期内，重复请求即使取不到正文也不会重做操作。遇到正文已释放或连接无法承载的已完成回执，先核对会话实际状态，再决定是否重试。

### 3.3 流式投影与非破坏性分叉

- **投递与优先级**　[会话投递](conversations/README.md#submission) 通过提交标识关联用户消息。中止和审批走控制通道，历史分页和正文回读走批量通道。
- **流式合流**　工具增量基于已经发送的内容追加，滚动快照按间隔替换并在结束前刷新。后台作业按所属调用结算。[投影与回读](conversations/README.md#content) 说明三种读取来源以及各自的预算。
- **分叉与 Secret 交接**：`session.fork` 不中断原流式会话；已授权的临时 Secret 通过认证私有帧 `studio.forkGrants` 一次性内存交接（上限 32 份 / 256 KiB / 60s，绝不落盘）。

---

## 4. 多目标（Local / SSH / WSL 2 / Web）一致性

- **执行目标抽象**：会话历史、工作区、分叉树状态与系统文件操作均按 `(targetId, workspaceId)` 隔离，离线支持原位重连。
- **文件系统边界**：
  - 工作区文件（`workspace.file.*`）强制路径包含性校验，阻止穿越与 NUL 注入。
  - 全机文件浏览（`fs.*`）由本机与 SSH 共用的 `system-files.ts` 执行校验；`omp-file:` 资源租约携带来源与目标主机标识。
- **Web 控制权围栏**：多设备连接同一共享 Host 时，写操作受 Host 控制版本号围栏保护；另一端接管时，当前端保留草稿并降级为只读查看，后台任务与 PTY Shell 继续运行。

---

[模型网关与 Connect](../../doc/README.md#proposals) 仍处于方案阶段。当前可用的接入方式见 [SSH](../ssh-workspaces.md) 和 [WSL](../wsl-workspaces.md)。

## 5. Runtime Overlay 与 Seam 补丁边界

`omp-patch/` 严格按文件归属分两层，避免升级上游 `oh-my-pi` 时产生灾难性冲突：

- **Overlay（`omp-patch/overlay/`）**：Studio 自有源码（`packages/coding-agent/src/studio/**`），上游不存在，按普通代码维护。协议镜像由 `scripts/sync-studio-protocol.mjs` 同步至 `studio/generated/`。
- **Seam（`omp-patch/patches/0001..0004-*.patch`）**：仅对上游已有文件的最小接缝改动，分组权威名单在 `scripts/omp-seam.mjs`。
- **反向导入冻结**：上游生产源码对 `studio/` 的导入被 `scripts/architecture.test.mjs` 冻结在 `COMPOSITION_ROOT_STUDIO_IMPORTS`（仅 `cli.ts`、`main.ts`、`sdk.ts` 三个组合根），禁止在深层上游业务代码里反向依赖 `studio/`。
