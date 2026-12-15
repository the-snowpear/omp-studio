# SSH 与 WSL 本机模型网关架构审查及接入设计

2026-12-15 · 设计评审稿 · 本轮只交付文档

审查基线为 Studio `0050b19b`（桌面包 `0.2.18`）、OMP 子模块 `a5f826f1` 和当前工作区源码。下文的“工作主机”指运行 Studio 并持有模型配置的电脑 1，“执行端”指电脑 2 的 SSH 环境或本机的 WSL 发行版。浏览器、手机等控制设备不改变这两个角色。

**结论**　当前 Remote 已能借工作主机访问公网，无法把同步过来的回环模型地址绑定到工作主机。建议保留远端 Runtime、控制连接和流式传输，重做按目标生成模型配置及分发凭据的部分，增加受授权约束的模型 HTTP 转发。公网代理继续拒绝远端指定的私有目标。

| 产品已确认 | 对实现的约束 |
| --- | --- |
| SSH 与 WSL 首期同时支持回环模型网关 | 共用一套策略和传输逻辑，按连接或发行版分别记忆 |
| 自动识别，首次按连接确认要共享的供应商 | 普通重连自动恢复原决定，新增或改变的目的地需要重新确认 |
| 未选默认停用，可明确选择“使用远端同地址” | 未选、未确认、已撤销都不能意外访问电脑 2 的同地址服务 |
| 网关选择独立于公网出口 | “仅远端”可以和“本机 Magpie”同时生效，分别展示 |
| 先审查、后开发 | 下文的接口、状态、默认支持的协议及新增文件均为建议，尚未实现 |

**阅读路径**　产品评审先看第 1、3、8 节，开发评审看第 2、4 至 7 节，排期与验收看第 9、10 节。

## 1. 复现结果与主要发现

### 1.1 为什么本机联网成功，模型却连接被拒绝

案例使用 `openai-responses`，工作主机的 Magpie 位于 `http://127.0.0.1:3425/v1`。执行端收到相同地址，在自己的网络环境里访问回环端口。若该端口无人监听，就会得到截图中的连接拒绝。若恰好有服务监听，模型请求还可能到达另一套服务。后者是设计风险，本次未在真实执行端验证是否发生过误投。

```text
工作主机                                         执行端
models.yml ───────── 同步同一个 baseUrl ────────► models.yml
Magpie ◄── 本机访问 /v1/models 返回 200              │
                                                  ▼
公网 ◄── 工作主机出口 ◄── 网络通道 ◄── 代理 ◄── 公网请求
                                              远端 Runtime
                                                  │ 回环请求直接访问
                                                  ▼
                                       执行端 127.0.0.1:3425
```

| 严重度 | 已核实的行为 | 影响及修复点 |
| --- | --- | --- |
| 高 | [配置快照](../apps/desktop/src/remote/local-vault.ts#L72)和[远端写入](../apps/desktop/src/remote/provisioning.ts#L13)保留模型地址 | 工作主机上的回环地址在执行端改变了含义。同步前必须确定供应商使用哪台机器 |
| 高 | [快照会合并 API Key](../apps/desktop/src/remote/local-vault.ts#L85)，[凭据中继](../apps/desktop/src/remote/local-vault.ts#L96)在实例内复用，现有过滤主要针对 MCP | 现有信任模型允许向可信执行端同步凭据。新增按连接共享后，仅改 YAML 无法兑现停用和隔离承诺 |
| 高 | [首次附着先 bootstrap](../apps/desktop/src/remote/manager.ts#L315)，[首次同步和文件监听](../apps/desktop/src/remote/connected-services.ts#L26)没有共用一个有版本的提交过程 | 新策略若只在连接完成时生效，旧配置、运行中任务与异步同步可能交错。必须区分已连接、配置已落盘、Runtime 已采用 |
| 中 | [仅本机提示](../apps/renderer/src/workspaces/SshConnectionForm.tsx#L180)称所有请求转发，[状态事件](../apps/desktop/src/remote/connected-services.ts#L22)只含 local 或 remote | 界面不能证明某个模型的真实去向。分开展示公网策略、最近一次代理出口及各供应商状态 |
| 中 | [现有网络测试](../apps/desktop/test/remote-network.test.ts#L22)用公共域名模拟目标，[凭据测试](../apps/desktop/test/remote-provisioning.test.ts#L12)验证现有同步约定 | 现有用例无法覆盖同端口不同服务、按目标授权、撤销和热更新。需增加端到端行为测试 |

### 1.2 实证边界

- 在工作主机核对了连接保存的 `local-only`、Magpie 的地址和 API 类型。进程正在监听回环端口，不使用代理或凭据请求 `GET /v1/models` 返回 200。只证明检查时模型目录可访问，未验证付费推理、模型权限或历史故障时的服务状态。
- 使用当前 TypeScript 源码做内存实验。用虚拟文件、虚拟凭据服务执行 `LocalCredentialVault.snapshot → applyRemoteProvisioning`，供应商级和模型级两条回环 URL 都保留，模拟 API Key 被合并。本实验仅使用合成凭据。
- 给 `RemoteNetworkProxy` 注入记录拨号方向的模拟连接，在三种模式下分别请求 `127.0.0.1`、`localhost`、`::1`，九次均选择执行端，模拟拒绝后均未转发。先让公网请求经工作主机成功，再令回环失败，最后一次出口报告仍是 local。单独调用工作主机的 `localNetworkConnect`，回环目标得到 `PRIVATE_NETWORK_DESTINATION`。
- 未登录真实 SSH 服务器，未在 WSL 跑模型，没有远端抓包或进行中模型请求的证据。上述实验解释了截图与实现为何一致，未确定该次请求究竟由哪层绕过代理。第 10 节为后续验收计划。

## 2. 当前架构和三种联网模式

### 2.1 谁持有连接

| 阶段 | 当前职责及代码入口 |
| --- | --- |
| 选择执行目标 | [ExecutionTargets](../apps/renderer/src/workspaces/ExecutionTargets.tsx) 按目标管理客户端和工作区目录。[remoteTransport](../apps/renderer/src/workspaces/remoteTransport.ts) 按连接和上下文转发，工作区写入不会因掉线转回本机 |
| 准备环境 | [Desktop Main](../apps/desktop/src/main.ts#L509) 组装安装器、凭据库、连接管理和 Electron 系统代理解析。[manager](../apps/desktop/src/remote/manager.ts#L138) 持有配置、部署、附着和恢复。[channel](../apps/desktop/src/remote/channel.ts) 区分 SSH 与 WSL 启动 |
| 建立控制通道 | [transport](../apps/desktop/src/remote/transport.ts#L113) 核对协议、平台与预期包版本。[server](../apps/desktop/src/remote/server.ts#L89) 认证本地端点，限制同一实例的控制附着，拒绝其他所有者抢占。当前 [Remote 协议](../apps/desktop/src/remote/wire.ts#L7) 为 v3 |
| 建立网络通道 | [connected-services](../apps/desktop/src/remote/connected-services.ts#L13) 再附着一条通道，[服务端](../apps/desktop/src/remote/server.ts#L97) 校验它与当前控制连接的 attachment key、sequence 相符。控制通道下发网络模式和配置，网络通道承载反向打开的流 |
| 启动与执行 | [远端入口](../apps/desktop/src/remote/main.ts#L152) 设置独立 agent 目录，[Headless Host](../apps/desktop/src/remote/host.ts#L44) 提供工作区、文件、Git 和延迟启动的 Runtime。模型调用、工具执行与会话运行都可能依赖执行端状态 |
| 断开与恢复 | 网络通道意外关闭会触发控制连接重新同步。管理器优先重新附着原实例并更新 generation。断开桌面不保证远端任务停止，也不保证任务还能继续依赖本机服务 |

目前 `NetworkStreams` 以 `network.open` 建流，流内有 data、credit、end、close。每流初始窗口 256 KiB，分块 48 KiB，打开请求超时 20 秒。底层 [RemotePeer](../apps/desktop/src/remote/wire.ts) 另有帧与发送缓冲限制。可复用[这套背压与销毁机制](../apps/desktop/src/remote/network-stream.ts#L7)，但要单独验证多流竞争、超时后迟到的拨号和半关闭行为。建流超时不能用作模型生成总时限。

### 2.2 公网出口与私有地址

下表适用于进入 Studio 代理的请求。绕过代理的 SDK、外部 Shell、工具和独立进程各有自己的网络行为。网络设置不构成系统级路由保证。

| 目标 | 远端优先 | 仅远端 | 仅本机 |
| --- | --- | --- | --- |
| 普通公网模型服务 | 执行端先拨号，特定建连错误时回退工作主机并记忆目标 | 执行端 | 工作主机 |
| 识别为回环或私有 IP 的目标 | 执行端 | 执行端 | 执行端 |
| 内置凭据 broker | 工作主机专用服务 | 工作主机专用服务 | 工作主机专用服务 |
| 已授权本机模型网关（拟新增） | 工作主机专用服务 | 工作主机专用服务 | 工作主机专用服务 |

1. [Host 环境](../apps/desktop/src/remote/host.ts#L49) 设置 `PI_PROXY`、HTTP 代理变量和 `NO_PROXY`。OMP 自身的 [代理工具](../omp-patch/vendor/oh-my-pi/packages/ai/src/utils/proxy.ts#L63) 也优先判断本地地址。只移除环境变量不足以改变地址归属。
2. [远端代理](../apps/desktop/src/remote/network-proxy.ts#L93) 在公网出口选择前先处理 broker 和私有地址。远端优先按 host 与 port 记忆回退，仅在连接阶段尝试其他出口。HTTP 错误响应不会触发换路重发。
3. [工作主机出口](../apps/desktop/src/remote/local-network.ts#L14) 先排除私有目标，再过滤解析结果，最后使用直连、显式代理或系统代理。这里的“本机上游代理”是访问公网的代理，填入 Magpie 的模型接口无法建立模型映射。
4. “重新检查远端网络”调用 [network.reset](../apps/desktop/src/remote/ipc.ts#L131)，只清理[回退缓存](../apps/desktop/src/remote/network-proxy.ts#L92)。成功的普通代理连接才会报告出口，broker 不报告，代理外请求也不会报告。

SSH 使用系统客户端并设置 [ClearAllForwardings=yes](../apps/desktop/src/remote/platform.ts#L68)。WSL 使用同一套远端服务，当前[发行版配置](../apps/desktop/src/remote/manager.ts#L30)默认远端优先。设计应在两种环境统一执行授权，不依赖某台机器恰好能访问另一侧的回环地址。参见 [SSH 工作区](../docs/ssh-workspaces.md#L26) 与 [WSL 工作区](../docs/wsl-workspaces.md)。

### 2.3 哪些配置会跨机器

模型配置页面继续管理工作主机配置。快照读取 `models.yml`，可能展开环境变量或命令形式的 API Key，再合并本机凭据快照。执行端把模型文件写入私有 agent 目录，并更新 `config.yml` 的 model、modelRoles、disabledProviders、thinking、tier 和 broker，保留其他设置。两个文件各自用临时文件替换，尚无跨文件和运行中会话的统一生效确认。

OAuth 刷新经工作主机中继，刷新令牌留在工作主机。这个约定不等于所有 API Key 都只存在于工作主机。[现有测试](../apps/desktop/test/remote-provisioning.test.ts#L45)明确覆盖了 API Key 复制。新增网关必须同时审查 YAML、模型级覆盖、额外请求头、broker 读取和刷新、发现缓存以及已运行的模型对象。

OMP 支持[模型级地址](../omp-patch/vendor/oh-my-pi/packages/coding-agent/src/config/custom-models.ts#L87)、[按 API 生效的供应商覆盖](../omp-patch/vendor/oh-my-pi/packages/coding-agent/src/config/model-patch.ts#L33)和[模型目录刷新](../omp-patch/vendor/oh-my-pi/packages/coding-agent/src/config/model-registry.ts#L1585)。[Responses 适配器](../omp-patch/vendor/oh-my-pi/packages/ai/src/providers/openai-responses.ts#L804)会拼接 `/responses`，还可能选择 WebSocket。仅替换一处字符串既不能保证所有模型生效，也可能改变兼容性判断、缓存和会话延续行为。

## 3. 产品行为与授权范围

### 3.1 用户看见的三个选择

工作主机从自己的受信配置提取候选，首次连接显示目标、供应商、协议、脱敏后的地址及凭据处理方式。新建 SSH、从项目列表重连、WSL 首次打开都经过同一套决定逻辑。没有候选时不弹窗。建议提供“暂时跳过”，允许继续使用文件、终端和无关模型，待确认项保持停用。

| 选择 | 模型请求到达哪里 | 对应配置及凭据 |
| --- | --- | --- |
| 使用本机网关 | 工作主机批准的回环服务 | 执行端使用临时服务入口，工作主机注入上游凭据。提示执行端可消耗该供应商额度 |
| 停用（默认） | 两侧都不发该供应商的请求 | 不下发该供应商的配置和凭据，不参加发现或自动选模。历史引用保留并显示不可用原因 |
| 使用远端同地址 | 执行端按原地址直连 | 明示原有同步机制可能把该供应商 API Key 和相关配置写到执行端，经确认后沿用该路径 |

供应商是授权单位，目的地集合是其边界。未勾选并保存表示记住“停用”，关闭对话框仅表示暂未决定。变更某一项时其他决定不变。连接设置可随时调整或撤销，删除连接时清理授权。只允许工作主机所有者授权，未来的普通 Web、手机和协作客户端只能看到其已获权限内的状态。

### 3.2 候选识别和授权失效

- 第一版建议接收显式 HTTP 或 HTTPS URL，回环范围为 `localhost`、IPv4 `127.0.0.0/8` 和 IPv6 `::1`。主机名使用工作主机回环解析，拨号限于回环结果。TLS 保留原主机名、校验证书。局域网、自定义域名、通配监听地址、Unix socket、运行时插件临时生成的地址不自动纳入。无法确定归属的回环候选展示原因，默认停用。
- 以解析后的 scheme、host、有效端口、基路径和允许的 API 类型识别目的地，处理 IPv6 方括号、尾斜杠和默认端口。含 URL 用户信息、敏感查询参数、无法明确映射的路径或认证方案时，先提示修正或标为不支持。展示、持久化和日志均不使用原始带密 URL。
- 扫描供应商和模型覆盖，结合 OMP 的实际解析规则计算受影响模型。一个供应商有多个回环目的地时，列出完整范围，一次确认。混用公网与回环、跨地址认证或无法确定最终地址时，建议首版暂停该供应商的本机共享并提示拆分，避免共享一把凭据到错误目标。其他供应商照常工作。
- 仅从工作主机主动管理的模型源生成授权。执行端的项目设置、发现结果、重定向及工具参数不能增加共享地址。首版覆盖 Studio 选模和模型请求，不向终端、MCP、文件预览或任意程序开放通用端口。
- 按工作主机身份、连接 ID、实际目标身份、供应商 ID 和目的地集合摘要保存决定。重命名显示名称、普通重连或同目的地轮换密钥不重复询问。更换目标、用户、端口、安装根、发行版实例、供应商、路径或认证边界时使受影响授权失效。失效先关闭旧路由，再提示确认。
- [manager 当前比较的字段](../apps/desktop/src/remote/manager.ts#L166)只能检测部分目标变化。SSH 别名可能改指其他机器，WSL 同名发行版可能重装。建议在已认证目标私有状态中保存随机安装标识，用于变化检测，继续依赖系统 SSH 身份校验。该标识与每次启动变化的 Host instanceId 分开。无法确认连续性时重新询问。

### 3.3 一个可以直接演示的例子

同一工作主机同时打开三个执行目标，均存在名为 Magpie 的配置。操作其他目标不应改变已打开会话的路由。

| 执行目标 | 公网策略 | Magpie 决定 | 预期 |
| --- | --- | --- | --- |
| SSH A | 仅远端 | 使用本机网关 | 普通公网走 A，Magpie 走工作主机 |
| SSH B | 仅本机 | 使用远端同地址 | 普通公网走工作主机，Magpie 走 B 的 3425 |
| WSL Ubuntu | 远端优先 | 停用 | 公网沿用现有策略，Magpie 不可用且无请求 |

## 4. 技术取舍

| 方案 | 能否解决案例 | 主要代价与结论 |
| --- | --- | --- |
| 修改环境变量或放宽通用代理 | 不完整 | SDK 可主动绕过代理，普通网络请求也缺少供应商身份。保留当前私有目标限制 |
| SSH 反向端口转发 | 同端口空闲时可用 | 依赖 SSH 转发能力，面临端口冲突与共享范围问题，WSL 无法直接复用。适合作为人工诊断手段 |
| 专用 TCP 字节隧道 | 能覆盖多种协议 | 端口上的管理接口也可能被访问，难以限定方法、路径和凭据。当前需求只授权模型接口 |
| 改用上游 pi-native 或把全部推理迁回工作主机 | 可能，改动面大 | [pi-native 分发](../omp-patch/vendor/oh-my-pi/packages/ai/src/stream.ts#L1004)会改变适配器和凭据解析位置。需要重新核对目录、扩展、工具上下文及兼容性，现阶段收益不足 |
| **经现有网络通道转发受限模型 HTTP 请求** | **推荐** | 保持远端 Runtime 负责模型协议与工具，工作主机限定目的地和接口。代价在于 HTTP 流式转发、凭据隔离与配置生效管理 |

建议首先验证远端回环 HTTP 入口方案。首期以 Magpie 的 Responses 和 SSE 可用为交付基线。若真实 Runtime 不能可靠接收临时认证或保持适配器语义，再把接入点移到 OMP 的请求传输层。两条路径共用授权、协议和工作主机服务，概念验证决定是否需要改 Runtime。

## 5. 建议架构

```mermaid
flowchart LR
  subgraph A["工作主机"]
    UI["连接设置"] --> Policy["授权记录与模型配置生成"]
    Vault["本机配置和凭据"] --> Policy
    Vault --> Relay["受限模型 HTTP 服务"]
    Policy --> Relay
    Relay --> Magpie["Magpie /v1"]
    Public["现有公网出口"]
  end
  subgraph B["SSH 或 WSL 执行端"]
    Host["Headless Host"] --> Entry["仅回环的模型入口"]
    Host --> Runtime["OMP Runtime"]
    Runtime -->|"已批准模型"| Entry
    Runtime -->|"普通联网"| Proxy["现有网络代理"]
  end
  Policy -->|"控制通道，配置版本和路由标识"| Host
  Entry -->|"网络通道，模型服务流"| Relay
  Proxy -->|"需要本机公网出口时"| Public
```

### 5.1 保留、重写与新增

| 模块 | 改动建议 |
| --- | --- |
| [manager](../apps/desktop/src/remote/manager.ts)、[transport](../apps/desktop/src/remote/transport.ts)、[server](../apps/desktop/src/remote/server.ts) | 保留部署、单控制附着、心跳和恢复。明确控制通道与网络通道共同持有的连接生命周期，补充身份、能力和配置版本 |
| [local-vault](../apps/desktop/src/remote/local-vault.ts) | 保留本机原生凭据源。拆开读取原始模型配置、按目标决定可见性和解析所需凭据。将共享的远端 broker 视图改为按目标与附着隔离 |
| [connected-services](../apps/desktop/src/remote/connected-services.ts)、[provisioning](../apps/desktop/src/remote/provisioning.ts) | 改为每条连接一个串行同步流程，统一首次连接、配置修改、授权变更与重新附着，执行端提供实际生效回执 |
| [network-stream](../apps/desktop/src/remote/network-stream.ts)、[network-proxy](../apps/desktop/src/remote/network-proxy.ts)、[local-network](../apps/desktop/src/remote/local-network.ts) | 复用流传输。把“公网地址”和“具名服务”区分开，原有公网筛选不变。模型请求不走普通代理的选路与回退 |
| 拟新增的模型网关模块 | 工作主机负责候选与决定、路由登记、HTTP 接口约束、凭据注入。执行端负责受保护的本地入口、模型映射和生命周期。先在现有 remote 目录按职责分文件，无需新增独立守护进程 |
| [shared](../apps/desktop/src/remote/shared.ts)、[ipc](../apps/desktop/src/remote/ipc.ts) 和工作区 UI | 承载候选、确认和运行状态。Renderer 只传目标、候选引用与选择，不提交可拨号地址或取回密钥 |

工作区另有 Studio Connect 规划草案（`doc/omp-studio-connect-plan.md`，本次审查时尚未纳入 Git），提出将目标管理转移到常驻 Host。这里按其 P3a、P3b 的方向划分依赖，当前仍由 Electron 组装服务。模型网关核心只依赖 Node、已有通道和注入的配置与凭据源。将来由工作主机的 Host 接管这套对象和释放时机。桌面退出后是否继续可用，取决于连接持有者、凭据服务和 Magpie 是否都在运行。手机不会成为模型出口。

### 5.2 一次 Magpie 请求的具体路径

1. 工作主机从配置识别 `magpie` 的 `http://127.0.0.1:3425/v1`。经确认后，在当前附着登记一个不可猜测、可撤销的 routeId，关联确切的服务、基路径、API 和认证来源。
2. 执行端 Host 在自身回环随机端口提供一个受保护的 HTTP 入口。对供应商生成内部地址，例如 `http://127.0.0.1:<port>/r/<routeId>/v1`。路由 ID 用于选择路由，另需短期凭据验证调用。禁止把真实密钥或授权令牌放入 URL。
3. OMP 按原 provider ID、模型 ID 和 API 构造请求。执行端入口校验临时凭据，去掉内部前缀和本地认证，使用专用网络服务打开流。工作主机从当前连接的路由表取上游，检查方法与相对路径，向 Magpie 发送一次 `POST /v1/responses`。避免丢失或重复拼接 `/v1`。
4. 上游响应状态、允许的响应头、SSE 分块和结束信号沿原流返回。用户取消时双向关闭并中止上游。执行端同端口即便已有另一个 Magpie，也不会接到这条请求。

本机模型配置保留原值。临时地址仅出现在执行端受管配置中，不能回写本机模型编辑页、历史会话身份、配置导出或供应商图标来源。路由地址和凭据的更新需要同时处理已缓存的客户端、模型目录和会话续接。

### 5.3 请求和凭据边界

**工作主机执行最终授权。** 执行端只能选择当前连接下已批准的服务。工作主机服务可用进程内双工流接收 HTTP，或使用同等隔离的本地实现。不能让执行端传入任意 host、port 或完整上游 URL。按路由固定目标，检查每次请求，禁止跨路由复用已打开的连接。无需给局域网开放新端口。

- 首批建议实现明确的模型 API 组合。Magpie 必测 `GET /v1/models`、`POST /v1/responses` 及 SSE。常规 OpenAI 兼容 Chat Completions 和其他协议按实际适配器添加。原生 Ollama、Anthropic、音视频、后台续传、WebSocket 升级等在真实验证前标为待支持，不能仅凭地址相同宣称兼容。
- 限定每种 API 的方法、相对路径和必要查询参数。拒绝通用 CONNECT、任意转发、管理端点和越出基路径的请求，不自动跟随重定向，也不把可诱导客户端改投的 Location 交回 SDK。HTTP 每一跳重新处理 Host、连接相关头和消息长度，保留必要的模型语义头和内容编码。
- 工作主机按已确认的配置注入真实认证信息。执行端临时认证、代理认证、Cookie、用户自带上游认证和转发链头不得带给本地服务。禁止把含密的供应商或模型级 headers、API Key、命令原文、URL 参数复制到本机网关的远端配置。无法分离认证的模型明确标为不支持。
- 只在需要时解析凭据。停用项不执行凭据命令，也不进入 broker 的快照、刷新、用量和禁用列表。网关项的真实凭据同样从这些远端视图排除。工作主机校验凭据 ID 所属供应商。保持无关公网供应商及显式远端同地址的现有同步规则，保留 MCP 隔离。
- 回环监听仍需认证，随机端口不能代替访问控制。短期凭据绑定执行端入口、当前附着与路由，优先仅留内存。若适配器只能从文件读取，概念验证需明确受管文件权限、失效与清理方案。拥有同一执行账户控制权的程序仍可能使用已授予的推理能力。授权界面必须说明额度、输入及输出会经过哪些机器。
- 避免整段缓存模型请求和响应。按流传播背压，区分拨号超时、首包等待、流空闲与主动取消。按目标限制并发和排队，保护 broker、心跳及普通网络流。现有 broker 的 JSON 缓冲与大小限制不适用于模型正文。

## 6. 接口与同步时序

### 6.1 建议的最小契约

沿用现有 Remote 协议和 Desktop 目标管理 API。新增能力示例为 `modelGateway.v1`，由支持完整约束的执行端在认证后的 hello 中声明。支持判断还需核对实际 Runtime 和适配器。仅有版本号或网络代理可用不能推出网关可用。

```ts
type GatewayChoice = "disabled" | "on-host" | "on-target"

type GatewayDecision = {
  targetId: string
  targetIdentity: string
  providerId: string
  endpointDigest: string
  choice: GatewayChoice
}

type GatewayBinding = {
  providerId: string
  routeId: string
  api: string
  basePath: string
}

type NetworkDestination =
  | { service?: undefined; host: string; port: number }
  | { service: "broker" }
  | { service: "model-gateway"; routeId: string; revision: number }
```

以上是逻辑契约。持久化决定、执行端映射和传输目的地分开管理，工作主机根据当前连接确定所有者。当前 [network.open](../apps/desktop/src/remote/network-stream.ts#L60) 对全部服务要求 host、port，不能仅给旧结构加一个可选字段。旧 broker 对端仍按原形状通信，协商成功后才使用新分支。执行服务在实际打开请求时校验授权，未知服务不进入公网拨号。

| 流向 | 拟新增或扩展的操作 | 必要语义 |
| --- | --- | --- |
| Renderer → 工作主机 | `gateway.candidates`、`gateway.decide` | 返回脱敏候选及版本，保存决定时核对当前版本，避免用户确认期间配置改变 |
| 工作主机 → 执行端控制通道 | `provisioning.apply` 携带 revision、受限配置、停用集合与 bindings | 完整替换上一版映射，缺席项按撤销处理。只在能力协商成功后带新增字段 |
| 执行端 → 工作主机网络通道 | `network.open` 的 model-gateway 分支 | 通道身份、revision、routeId 同时有效才可开流。每个请求独立计数和取消 |
| 执行端 → 工作主机控制通道 | 配置回执及按需查询当前 revision | 区分落盘、已应用、等待会话刷新与失败。超时先查询，避免重复执行 |
| 工作主机 → Renderer | 扩展 `RemoteConnectionStatus` 的供应商状态列表 | 只含脱敏的目标、状态码、最近成功时间、错误阶段及可执行动作，语言由 UI 当前设置决定 |

### 6.2 首次连接与热更新

```mermaid
sequenceDiagram
  participant U as 工作主机用户
  participant H as 连接管理器
  participant R as 执行端 Host
  participant M as 远端 Runtime
  H->>R: 控制附着与能力协商
  R-->>H: 目标身份、实例、支持能力
  H->>R: 绑定同一附着的网络通道
  H->>H: 从工作主机模型源计算候选和已有决定
  opt 需要确认且有交互窗口
    H->>U: 本目标的新增或变化项
    U-->>H: 使用本机、停用、使用远端同地址
  end
  H->>H: 收回失效路由，准备新路由和受限凭据视图
  H->>R: 应用配置版本及供应商映射
  R->>R: 生成受保护的入口，写入受管配置
  R->>M: 刷新在用模型，或登记下次启动版本
  R-->>H: 报告配置版本及各供应商生效状态
  H->>U: 显示实际可用的模型和出口
```

1. 保留必要的控制握手与只读状态获取。审查现有 bootstrap 是否触发模型发现、后台任务或 Runtime 唤醒。执行端从冷启动起就要阻止受管模型使用未经核对的历史路由，不能只依赖桌面禁用按钮。活动会话和定时任务也需覆盖。
2. 每个目标串行处理初始快照、文件变化、授权变化和重连。先订阅再计算快照，处理期间有更新则合并至下一轮。[现有服务端](../apps/desktop/src/remote/server.ts#L97)在网络附着时核对身份，新增的授权还应在控制通道被替换或关闭时立即失效。每次建流都按当前附着核对，并以附着身份和递增配置版本丢弃迟到结果。相同版本重复应用不重建路由，过期版本不能覆盖新状态。
3. 对未授权供应商同时处理模型列表、默认角色、自动回退、子代理、后台任务及发现缓存。历史对话所选模型不可用时保留原引用并提示选择，不能悄悄换供应商继续发送。不能单靠删除 YAML 项来屏蔽可被重新发现的内置模型。
4. 在执行端先生成完整的下一版配置，再更新受管文件和运行态。记录最后成功提交的版本，部分落盘或异常退出时暂停受影响的模型，重新同步后一致启用。可回退到仍获授权的上一版，撤销的项不得复活。
5. 已运行的 Runtime 必须验证模型注册表和活跃会话真正采用了新路由。文件写入完成只表示落盘，不能用来宣称热切换成功。若现有刷新路径不足，增加类型化的 Runtime 操作或在会话处于安全边界时提示重新加载。不得杀掉正在执行的工作来刷新配置。

## 7. 断线、撤销、迁移与回退

| 事件 | 要求 |
| --- | --- |
| 工作主机网关未启动 | 仅该供应商不可用，提示检查工作主机服务。无请求到达执行端同地址。可再次做只读检查，不自动发起推理 |
| 网络中断或控制附着被替换 | 撤销该附着的路由和凭据视图，关闭相关流。执行端保留受控的不可用状态，停止接受旧入口请求。断线不等于远端任务已经结束 |
| 重连同一目标或 Host 重启 | 保留用户决定，重新核对身份、能力和地址。按新附着签发路由与临时凭据，重新同步后只接收新请求。其他连接不受影响 |
| 用户撤销或地址变化 | 工作主机先拒绝新请求并中止相关在途流，再同步执行端并清除入口、缓存和旧凭据。显示中止原因，提示已发送内容与可能费用无法撤回 |
| 上游 401、429、5xx 或流中断 | 保留可识别的错误类别。网关层不重放、不换路。已写入上游后结果可能未知，必须区分 OMP 自身重试和网关重试，在真实适配器上确认行为 |
| 工作主机退出、WSL 停止、连接删除 | 释放对应监听、订阅和流。删除连接时移除决定。离线执行端无法即时清除的旧配置在下一次受控连接时处理，清楚提示残留风险 |

**已有用户迁移。** 新版首次识别旧连接的回环候选时不从 `networkMode` 猜测意图。首次确认前停用，提供“使用远端同地址”保留原场景。无界面的自动重连不弹阻塞式窗口。既有连接可能已把真实密钥写到执行端，启用新策略只能停止后续分发，无法证明所有历史副本已删除。建议明确给出清理受管副本及必要时轮换密钥的提示，不改用户项目内的配置。

**版本错配。** 沿用现有协议及包版本检查。握手已通过但缺网关能力时不发送新方法、新字段或新服务流。没有回环候选时保持原流程。有回环候选时仅在能够保证停用和隔离的情况下同步其他供应商，无法保证时阻止本次模型同步并提示升级。若旧端无法阻止历史配置继续用于新请求，应停止建立该目标的可操作连接，保留本地书签和既有任务状态说明。旧工作主机连接已迁移执行端时也应阻止无版本旧快照覆盖新策略。

**回退。** 先撤销网关路由并让执行端确认停用，再移除临时入口和新配置。回退软件不能恢复未经授权的原始模型快照。若旧版缺少这一保证，暂停该连接的模型功能并给出手动迁移说明。不要修改工作主机的源 `models.yml` 或强制停止其他桌面的任务。

## 8. 界面、诊断与隐私

- SSH 连接设置和 WSL 发行版菜单共用“本机模型网关”管理面板。首次确认与日后编辑展示同样的目标、供应商和三种决定。现有模型配置页仍编辑工作主机源配置，另行展示当前目标的可用状态。
- 工作位置菜单区分“公网出口策略”“最近代理出口”“模型网关”。多个供应商时显示可用数量和异常项。切换连接后不能沿用其他目标的状态。没有代理事件时不推断当前请求的出口。
- “重新检查远端网络”继续只重置公网回退。另设“检查模型网关”，优先使用适配器支持的只读请求。检查通过应表述为“模型目录可访问”或“端口可连接”，不能保证推理成功。没有安全的只读接口时显示尚未验证。
- 状态来源为工作主机的结构化数据。按目标、供应商和附着代次更新，记录阶段、错误码、延迟与中断原因。日志不含请求正文、响应片段、完整 URL、敏感头、临时凭据、路由标识和认证文件。
- 文案遵循[本地化约定](../docs/localization.md)。预览开关下只使用 Renderer fixture，操作不写入真实授权。关闭预览只用真实状态，两种模式均验证同页切换语言、草稿和选择保留。

| 场景 | 中文示例 | English |
| --- | --- | --- |
| 两条路径并存 | 公网走远端 · Magpie 走本机 | Internet via remote · Magpie via this computer |
| 首次未确认 | Magpie 已停用，等待确认 | Magpie is disabled pending confirmation |
| 使用远端同地址 | 使用远端同地址，可能同步 API 密钥 | Use the same address on the remote host. The API key may be synced. |
| 工作主机拒绝连接 | 无法连接本机 Magpie，请检查服务是否启动 | Cannot connect to Magpie on this computer. Check that the service is running. |
| 流中断 | 模型连接已中断，请求可能已送达 | Model connection lost. The request may have reached the provider. |

## 9. 开发顺序与评审条件

| 顺序 | 独立交付物 | 进入下一步的条件 |
| --- | --- | --- |
| 1. 两端概念验证 | 在隔离测试环境用真实 OMP 和可记录请求的模型替身打通 Responses、SSE、取消及首次发现。验证临时认证、带前缀的 baseUrl、API 兼容性和现有会话刷新 | 双端同端口时只有指定一侧收到请求。若入口改写改变适配器行为或无法保证停用，先确定 Runtime 接入点 |
| 2. 按目标授权和配置生成 | 新旧连接迁移、候选版本、三态决定、凭据视图与停用规则 | 两个并发目标的快照、broker、缓存互不串用。停用项不触发密钥解析或模型发现 |
| 3. 服务协议和生命周期 | 双端能力协商、具名服务、入口和转发、配置版本、撤销与断线恢复 | 过期请求失效，已发送的请求不由转发层重放，公网代理和原有 broker 回归通过 |
| 4. 产品接入 | SSH 与 WSL 首次确认、管理、状态、诊断、双语及预览 | 从侧栏重连和新建工作区都遵守选择。真实与预览数据互斥 |
| 5. 迁移与实机验收 | 旧连接升级、回退、平台与多目标记录，更新用户说明 | 第 10 节关键场景有实际证据，明确列出尚未支持的协议和平台 |

如需 Runtime 变更，按 [OMP 补丁流程](../omp-patch/README.md) 通过 vendor 编辑和 regen 回收，使用类型化 Bridge，独立评审协议及 Runtime 版本。若无需改 Runtime，避免无关的补丁及发布变动。

## 10. 验收矩阵

使用两个可区分来源的测试服务，一个在工作主机，一个在执行端，均监听各自回环的 3425。记录每侧收到的请求次数、方法、脱敏路径、首块到达、取消和关闭。用合成凭据比对隔离结果，避免在日志中输出实际值。

| 编号 | 场景 | 通过条件 |
| --- | --- | --- |
| A1 | SSH 与 WSL 分别首次连接，存在多个供应商 | 仅首次或范围变化时确认。未选和跳过均无模型请求，其他工作区操作正常 |
| A2 | 三种公网模式 × 三种网关决定 | 每种模式下，本机选择只命中工作主机，远端选择只命中执行端，停用两边均为零。另验证普通公网请求仍遵循原策略 |
| A3 | IPv4、IPv6、localhost、带路径前缀及模型覆盖 | 路径拼接正确，认证与请求头符合所选服务。多个回环目的地全部展示，不确定时停用并解释原因 |
| A4 | `openai-responses` 目录发现、流式工具调用、取消及大响应 | 工作主机收到预期模型请求，首块在结束前到达，慢消费者不导致无界积压，取消释放上游和流 |
| A5 | 上游不可用、401、429、5xx、重定向、流中掉线 | 不换目标，区分未送达与结果未知。对每次上层尝试核对上游计数，网关没有额外重发 |
| A6 | 同时连接 SSH A、SSH B 和 WSL，分别选择三种策略 | 单独改动、撤销或断开 A 不改变 B 与 WSL 的状态。旧连接不能取得新路由或其他目标的凭据 |
| A7 | 活动会话、子代理、自动角色、定时任务、运行中重新配置 | 新请求使用已生效的版本。未授权模型不被自动重新发现，迟到事件和旧配置不覆盖新决定 |
| A8 | 断网重连、进程重启、工作主机退出、发行版停止 | 原决定按目标恢复，旧入口与临时凭据失效，未完成推理不被网关重新发起 |
| A9 | 历史含密配置、缺能力的对端、配置写入中断、版本回退 | 新版本不重新分发禁用项，旧快照不能恢复已撤销权限，失败状态和恢复动作可见 |
| A10 | 模型接口边界、认证、日志和预览 | 非模型接口不被转发，真实密钥不出现在网关项的远端配置或 broker 结果中。预览操作不产生真实授权 |
| A11 | 双语、同页切换、目标切换、故障后重新检查 | 预览与真实模式分别完成 zh → en → zh。选择保留，目标状态准确，公网出口与模型状态不互相覆盖 |

优先扩展 [remote-network](../apps/desktop/test/remote-network.test.ts)、[local-network](../apps/desktop/test/local-network.test.ts)、[remote-provisioning](../apps/desktop/test/remote-provisioning.test.ts) 和 [remote-manager](../apps/desktop/test/remote-manager.test.ts) 的行为用例。实现阶段按仓库约定选择 desktop、renderer 和所涉及包的检查切片，核对核心名单是否覆盖专项测试。协议能力变化补跑 tooling，Runtime 改动执行相应专项检查。

实机记录至少区分 Windows 工作主机到 Linux SSH、Windows SSH 和 WSL，补充 macOS Apple Silicon 与 Linux x64 工作主机的 SSH 验证。记录 Host 与 Runtime 版本、协议类型、目标组合、测试结果和未验证范围。最后使用真实 Magpie 做一次经授权的最小推理，单独记录模型目录与推理结果。
