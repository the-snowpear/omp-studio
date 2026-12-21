# 架构总览与防交叠边界规范

OMP Studio 是构建在 **受控 OMP Runtime**（`oh-my-pi`）之上的跨平台桌面与 Web 工作台。界面不解析 TUI 文本、ANSI 转义序列或按键宏，全部控制都通过类型化的 **Studio Bridge** 与 **Host Facade** 完成。

> **权威优先级**：当文字说明与代码定义冲突时，**以 TypeScript 契约（`packages/studio-protocol`、`packages/client-contract`）与 [`scripts/architecture.test.mjs`](../scripts/architecture.test.mjs) 为准**。具体功能的文件落点见 [`doc/feature-index.md`](../doc/feature-index.md)。

### 深度架构专题

设计新功能或做跨层重构前，请按改动域阅读对应专题：

- **[Host 组装、Studio Bridge 与多目标架构](architecture/runtime-bridge-and-host.md)** — 启动组装链、Authority Lock、Bridge 握手/Epoch/账本、`outcome_unknown` 恢复、SSH/WSL/Web 共享 Host 与 Overlay/Seam 边界。
- **[Renderer、统一窗口与对话流架构](architecture/renderer-and-workbench.md)** — `WorkbenchWindows` 与 `Dock` 投影、对话虚拟化与切换稳态、Composer 草稿与秘密隔离、预览模式、动效与低配降级、跨进程国际化。
- **[对话架构与维护指南](architecture/conversations/README.md)** — 从首次发送到历史回读，定位桌面 Host、内容、目录和工具链的责任边界，附设计基线、变更记录和可运行的回归用例。
- **[开发者扩展指南](extending.md)** — 新增 query/command、Dock 面板与统一设置项的端到端路径。

---

## 1. 进程与通信拓扑

```mermaid
flowchart LR
  subgraph Clients["客户端视图层"]
    R["Desktop Renderer<br/>(apps/renderer · React)"]
    W["Web / Mobile Browser<br/>(apps/renderer · HTTP/WS)"]
  end

  subgraph Desktop["Electron 主进程 (apps/desktop)"]
    IPC["ipc.ts + preload<br/>(类型化通道与独立壳桥)"]
    Shell["本机壳能力<br/>窗口 / 托盘 / 通知 / 托管浏览器 / 终端 / 更新"]
  end

  subgraph Host["独立 Host 进程（桌面独占或多端共享）"]
    Facade["Product Facade<br/>(runtime / history / models / workspace / evaluations)"]
    LocalSvc["Host 自有服务<br/>Session Catalog / Archive / models.yml<br/>Skills / Git / Workspace Registry / System Files"]
    BridgeClient["Studio Bridge Client<br/>Ledger / Receipt / Epoch / Projector"]
  end

  subgraph Runtimes["OMP Runtime (omp --mode studio-host)"]
    LocalRT["本机 Managed Runtime<br/>Named Pipe / Unix Socket"]
    RemoteRT["SSH / WSL 2 远端 Host + Runtime<br/>(独立运行环境包)"]
  end

  R -->|"window.ompStudio"| IPC
  IPC -->|"认证通道 · Named Pipe / UDS"| Facade
  W -->|"配对 HTTP(S) / WebSocket<br/>(transport-web)"| Facade
  Facade --> LocalSvc
  Facade --> BridgeClient
  BridgeClient -->|"Studio Bridge 帧协议"| LocalRT
  IPC -.->|"SSH / WSL 传输"| RemoteRT
```

---

## 2. 包分层与单向依赖

包之间的值依赖必须**单向无环**，由 [`scripts/architecture.test.mjs`](../scripts/architecture.test.mjs) 在每次 `npm run check` 编译前秒级拦截：

```mermaid
flowchart TD
  renderer["apps/renderer<br/>(唯一允许 React)"]
  desktop["apps/desktop<br/>(唯一允许 Electron)"]

  client["@omp-studio/client"]
  tdesk["@omp-studio/transport-desktop"]
  tweb["@omp-studio/transport-web"]
  facade["@omp-studio/host-client-api"]
  host["@omp-studio/studio-host"]
  installer["@omp-studio/runtime-installer"]
  contract["@omp-studio/client-contract"]
  proto["@omp-studio/studio-protocol"]
  plat["@omp-studio/platform"]
  pwin["@omp-studio/platform-win32"]
  pmac["@omp-studio/platform-darwin"]

  renderer --> client
  renderer --> contract
  desktop --> facade
  desktop --> tdesk
  desktop --> tweb
  desktop --> pwin
  desktop --> pmac

  client --> contract
  client --> proto
  tdesk --> contract
  tweb --> contract
  facade --> contract
  facade --> host
  facade --> proto
  host --> installer
  host --> proto
  installer --> proto
  contract --> proto
  pwin --> plat
  pmac --> plat
```

---

## 3. 防交叠核心：唯一真相源（Single Source of Truth）

重构或加功能时，**禁止为以下任意领域再造第二套状态机、第二份缓存或并行权威**：

| 领域 | 唯一权威（Authority） | 允许的只读投影 / 派生层 | 禁止行为 |
|---|---|---|---|
| **语义命令与 Query 名单** | `packages/client-contract/src/operations.ts`（客户端）<br/>`packages/studio-protocol/src/contracts/commands.ts`（Runtime） | `host-client-api/src/facade/` 分发、`sync-studio-protocol.mjs` 生成镜像 | 绕过契约新增通用 `invoke(channel, payload)` |
| **输入参数校验** | Runtime 操作：overlay `*-protocol.ts` / `bridge-protocol.ts`<br/>Host 自有服务：该服务内部 | Facade 仅拦伪造私有字段（`rejectPrivateOperationFields`） | 在 `contracts/`、Facade、Desktop、Renderer 重复写校验器，或写 `validate*Result`/`validate*Event` 输出校验器 |
| **窗口与工具几何布局** | `apps/renderer/src/dock/windows.ts`（`WorkbenchWindows`） | `dock/` 作为只读投影渲染侧栏/底栏/浮窗/胶囊 | 在 Dock 或单个面板组件里另存一套窗口几何/分屏状态 |
| **活跃对话正文与流式态** | `apps/renderer/src/conversation/conversationStore.ts`（有界 2,000 items / 24 MiB） | `@omp-studio/client/src/reducer.ts`（仅推进 cursor，不存正文） | 在 `reducer.ts` 或 React state 里囤积完整对话正文 |
| **首发与投递** | Host `conversation-coordinator.ts` 与 `delivery-journal.ts` | Composer 的 Outbox 和目录过渡行 | 未核对提交身份就重发 |
| **会话目录** | JSONL 历史与 Host `SessionCatalogIndex` | 可重建的 SQLite 缓存、按目标和项目划分的目录投影 | 从正文进度推断列表次序或完成提醒 |
| **工具与计划** | [共享投影核](../packages/studio-protocol/src/contracts/transcript-projection.ts) 与对应调用、评审的公开字段 | 工具适配器、标题卡、用户触发的分片读取 | 用裸工具 ID 跨消息关联，或在挂载时拉取计划正文 |
| **历史/归档对话正文** | Host `session-archive-reader.ts`（`session.transcript.readPage`） | Renderer 按页读取 | 为了读历史而强行拉起 Runtime 进程 |
| **运行设置（Runtime Settings）** | overlay `settings-registry-service.ts` + Renderer `settings/registry/` | 预览模式 `settingsRegistryPreview.ts` | 按 Runtime 版本号新建 `runtime*.ts` 设置文件 |
| **预览模式开关** | `apps/renderer/src/preview/mode.ts`（`PREVIEW_MODE_SWITCH_ENABLED`） | 仅 `apps/renderer/src/preview/` 可读取 | 在 Host/contract 引入预览标记，或真实数据为空时偷偷回退 mock |
| **动效与减弱动效** | `styles/tokens.css`（数值）+ `styles/motion.css`（模式）+ `src/motion.ts` | `data-perf-tier~="L1"` 统一收口减弱动效 | 组件 CSS 写字面时长/裸曲线/`transition: all`，或绕过 `motionReduced()` 直查系统偏好 |
| **平台路径与差异** | `apps/desktop/src/platform/`（`desktop-paths.ts` 等） | 其余模块通过 `{ platform, env }` 参数注入 | 在业务模块散落 `process.platform` 判断 |

---

## 4. 通道与能力归属矩阵

不要把桌面壳能力塞进 `client-contract`，也不要把领域业务塞进 `ompStudioChrome`：

| 通道 / 入口 | 暴露面 | 负责范围 | 典型例子 |
|---|---|---|---|
| **Host 语义通道** | `window.ompStudio`（[桌面通道定义](../packages/transport-desktop/src/channels.ts)）与 `transport-web` | 所有领域 `query` / `command` / `subscribe`，桌面与 Web 共享同一套契约 | 对话、审批、模型、Git、文件读写、Agent Hub、设置、Time Travel、评测 |
| **独立 Preload 壳对象** | `ompStudioChrome` / `ompStudioTerminal` / `ompStudioRemote` / `ompStudioWebAccess` / `ompStudioMobileAccess` / `ompStudioPerf` | 仅桌面壳或独立传输流能力，不进 `DESKTOP_IPC_CHANNELS` | 窗口控制、托盘/通知、原生对话框、PTY 终端与 tmux、SSH/WSL 目标管理、Web/手机配对、只读 GPU/低配档位、应用更新 |
| **私有旁路通道** | 独立认证帧或本地专用通道（不进 Bridge 事件账本） | 高频流、瞬时采样或一次性敏感交接 | 语音听写音频流、本地输入预测、`studio.forkGrants` Secret 一次性内存交接 |

---

## 5. 跨目标与冷热态边界

| 能力类别 | 冷态（无 Runtime） | 本机桌面 | SSH / WSL 2 | 独立 Web 工作台 |
|---|---|---|---|---|
| 会话目录、归档阅读、模型配置、Skills 扫描 | 可用 | 可用 | 可用（远端 Host） | 可用（共享 Host） |
| Git / GitHub / GitLab、工作区文件、全机文件浏览（`fs.*`） | 可用 | 可用 | 可用（共用 `system-files.ts`） | 可用（操作 Host 路径） |
| 对话发送、审批、Plan、子代理、MCP 运行态、选择性提交 | 需启动 Runtime | 可用 | 可用（远端 Runtime） | 持有控制权时可写，否则只读 |
| 独立系统窗口、托盘、系统回收站、`systemFile*` Shell 动作 | — | 仅本机桌面 | 不可用 | 不可用 |

---

## 6. 反模式清单与自动化守卫

| 禁止行为（Anti-Pattern） | 为什么会产出屎山 | 守卫方式 |
|---|---|---|
| 在 `packages/*` 反向依赖上层包，或形成依赖环 | 破坏分层、无法独立编译与复用 | `scripts/architecture.test.mjs`（自动拦截） |
| Renderer 导入 Node 内置模块、`electron` 或相对导入 vendor TS | 破坏沙箱隔离与构建边界 | `scripts/architecture.test.mjs`（自动拦截） |
| Host 包导入 `@omp-studio/testkit` 或把 mock 写进 Host | 演示数据污染真实运行态 | `scripts/architecture.test.mjs`（自动拦截） |
| 在 `contracts/` 加重复校验器或写 `validate*Result`/`validate*Event` | 契约膨胀、每次改字段要同步改 4 处 | `scripts/architecture.test.mjs`（自动拦截） |
| 上游接缝补丁新增未登记的 `studio/` 反向导入 | 升级上游 `oh-my-pi` 时冲突失控 | `scripts/architecture.test.mjs`（自动拦截） |
| 普通单选下拉不用 `AppSelect`；组件 CSS 写字面动效 | 视觉与性能档位失控 | `check-renderer-selects.mjs` / `check-renderer-motion.mjs`（自动拦截） |
| 把 `accepted` 当作成功，或用 PTY 输出解析驱动 UI 状态 | 断线/并发下状态永久漂移 | 设计红线（见 [Bridge 专题](architecture/runtime-bridge-and-host.md)） |
| 真实数据为空时回退到预览 fixture | 掩盖真实故障、误导用户 | 设计红线（见 [Renderer 专题](architecture/renderer-and-workbench.md)） |
| 手改 `omp-patch/patches/*.patch` | 补丁顺序与哈希漂移 | 固定走 `omp:overlay:apply` → `omp:patches:regen` |

---

## 7. 平台目录与安全不变量

- **平台目录布局**（唯一定义：`apps/desktop/src/platform/desktop-paths.ts`）：
  - **Windows**：状态根 `%APPDATA%\omp-studio`（日志 `logs/`、密钥 `keys/`）；Runtime 与更新缓存 `%LOCALAPPDATA%\omp-studio\{runtimes,updates-v2}`；内置种子 `<安装目录>\runtime\versions`。
  - **macOS**：全部可写数据在 `~/Library/Application Support/omp-studio`；内置种子 `Contents/Resources/runtime/versions`。
  - **Linux**：`$XDG_CONFIG_HOME/omp-studio`（默认 `~/.config/omp-studio`）；内置种子 `<resourcesPath>/runtime/versions`。
- **安全红线**：Renderer 零特权（拿不到 Bridge token、进程句柄、OMP 内部会话路径）；未知 mutation 失败关闭；工作区文件操作强制包含性校验；`fs.*` 由 `system-files.ts` 统一把关；签名私钥不进包；远端加密凭据（如 Hindsight token）仅驻留远端内存、断开即清。

---

## 文件工作台

[文件工作台架构与验收记录](architecture/file-workbench.md) 说明格式和语言识别、同一文档的多视图编辑、版本冲突、Git 审阅及选区交接。原始取舍与后续分段读取计划见[升级方案](../doc/file-workbench-architecture-plan.md)。

## 待实施方案

[Studio Connect 与本机模型网关](../doc/README.md#proposals) 分别规划多端协作与工作主机模型服务的授权访问。现有远程使用方式见 [Web](web-ui.md)、[SSH](ssh-workspaces.md) 和 [WSL](wsl-workspaces.md)。

## 历史参考

[`doc/BACKEND_FOUNDATION.md`](../doc/BACKEND_FOUNDATION.md) 与 [`doc/FRONTEND_INTEGRATION.md`](../doc/FRONTEND_INTEGRATION.md) 记录了早期落地前的基线设计，仅作历史考古参考；现行实现以本文、相关专题与 TypeScript 契约为准。
