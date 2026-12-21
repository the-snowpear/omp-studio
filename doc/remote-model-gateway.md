# SSH 与 WSL 本机模型网关架构审查及接入设计

2026-12-15 · 设计评审定稿（POC 门禁就绪）· 本轮只交付文档

审查基线为 Studio `0050b19b`（桌面包 `0.2.18`）、OMP 子模块 `a5f826f1` 和当前工作区源码。下文的“工作主机”指运行 Studio 并持有模型配置的电脑 1，“执行端”指电脑 2 的 SSH 环境或本机的 WSL 发行版。浏览器、手机等控制设备不改变这两个角色。

**结论**　当前 Remote 已能借工作主机访问公网，无法把同步过来的回环模型地址绑定到工作主机。建议保留远端 Runtime、控制连接和流式传输，重做按目标生成模型配置与凭据视图，并采用**“带作用域隔离的合成保留域名（`http://<slug>-<scopeHash>.gateway.omp.invalid/...`）+ 复用 `RemoteNetworkProxy` 内存路由表 + 工作主机无端口进程内 HTTP 转发”**方案：将稳定的模型逻辑地址与动态附着路由解耦，工作主机执行最终授权与凭据注入，公网代理继续拒绝远端指定的私有目标。**当前架构方向已基本成熟，正式开发前须先完成第 9 节列出的 6 项 P0/P1 POC 实证。**

| 产品已确认 | 对实现的约束 |
| --- | --- |
| SSH 与 WSL 首期同时支持回环模型网关 | 共用一套策略和传输逻辑，按连接或发行版分别记忆 |
| 自动识别，首次按连接确认要共享的供应商 | 普通重连自动恢复原决定，新增或改变的目的地需要重新确认 |
| 未选默认停用，可明确选择“使用远端同地址” | 未选、未确认、已撤销都不能意外访问电脑 2 的同地址服务 |
| 网关选择独立于公网出口 | “仅远端”可以和“本机 Magpie”同时生效，分别展示 |
| 先审查、后验证、再开发 | 下文的接口、状态、默认支持的协议及改动方案均为评审修订建议，尚未实现 |

**阅读路径**　产品评审先看第 1、3、8 节，开发评审看第 2、4 至 7 节，POC 门禁、排期与验收看第 9、10 节。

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
| 高 | [配置快照](../apps/desktop/src/remote/local-vault.ts#L72)和[远端写入](../apps/desktop/src/remote/provisioning.ts#L13)保留模型地址 | 工作主机上的回环地址在执行端改变了含义。同步前必须确定供应商使用哪台机器，并将本机网关项改写为带作用域隔离的稳定逻辑地址 |
| 高 | [快照会合并 API Key](../apps/desktop/src/remote/local-vault.ts#L85)，且只展开了 `apiKey` 的环境变量与 `!command`，未处理 `headers` 中的动态凭据（[resolve-config-value](../omp-patch/vendor/oh-my-pi/packages/coding-agent/src/config/resolve-config-value.ts#L159)）；[凭据中继](../apps/desktop/src/remote/local-vault.ts#L96)在实例内复用且主要过滤 MCP | 现有信任模型允许向可信执行端同步凭据。新增按连接共享后，必须同时隔离 `apiKey`、provider/model 级 `headers` 及按目标隔离的 broker 视图，仅改 YAML 无法兑现停用与隔离承诺 |
| 高 | [首次附着先执行 bootstrap](../apps/desktop/src/remote/manager.ts#L326)，再经 [options.connected](../apps/desktop/src/remote/manager.ts#L331) 触发同步；[首次同步和文件监听](../apps/desktop/src/remote/connected-services.ts#L26)没有共用有版本的串行提交流程；且 [models.available.refresh](../omp-patch/overlay/packages/coding-agent/src/studio/services/model-roster-service.ts#L238) 与 [refreshScopedModels](../omp-patch/vendor/oh-my-pi/packages/coding-agent/src/session/agent-session.ts#L9840) 不能单独证明已运行会话、子代理和定时任务已刷新 `disabledProviders` 或放弃旧直连模型 | 若远端磁盘留有历史回环配置，或已有运行中任务持有旧直连地址，冷启动与撤销窗口可能误发请求。首轮配置与路由门控须前置到 `bootstrap` 之前，并把运行中撤销与历史直连模型失效作为独立验证项 |
| 高 | [Host 环境](../apps/desktop/src/remote/host.ts#L49) 只设置 `PI_PROXY` 与标准代理变量，未清理远端继承的 `PI_PROXY_*` 或 `no_proxy`；上游 [proxy.ts](../omp-patch/vendor/oh-my-pi/packages/ai/src/utils/proxy.ts#L134) 中 `PI_PROXY_<PROVIDER>` 优先级高于 `PI_PROXY` | 即使使用 `.invalid` 合成域名，若存在供应商专属代理变量（或 agent `.env` 注入），请求仍会先交给其他代理而非 Studio 网关。远端 Host 必须清理继承变量并明确代理优先级 |
| 中 | [仅本机提示](../apps/renderer/src/workspaces/SshConnectionForm.tsx#L184)称所有请求转发，[状态事件](../apps/desktop/src/remote/connected-services.ts#L22)只含 local 或 remote | 界面不能证明某个模型的真实去向。分开展示公网策略、最近一次代理出口及各供应商网关状态 |
| 中 | [现有网络测试](../apps/desktop/test/remote-network.test.ts#L22)用公共域名模拟目标，[凭据测试](../apps/desktop/test/remote-provisioning.test.ts#L12)验证现有同步约定 | 现有用例无法覆盖双端同端口隔离、跨工作主机接管隔离、运行中撤销、多流背压和 WSL 网络模式差异。需增加端到端行为测试 |

### 1.2 实证边界

- **工作主机与内存模型实验**：核对了连接保存的 `local-only`、Magpie 的地址和 API 类型；本机无代理请求 `GET /v1/models` 返回 200（仅证明当时模型目录可访问，未验证付费推理）。使用当前源码与合成凭据运行 `LocalCredentialVault.snapshot → applyRemoteProvisioning`，证实供应商级和模型级两条回环 URL 均被保留且 API Key 被合并；对 `RemoteNetworkProxy` 注入模拟拨号，三种模式下 `127.0.0.1`、`localhost`、`::1` 九次均选择执行端，单独调用 `localNetworkConnect` 得到 `PRIVATE_NETWORK_DESTINATION`。
- **本机 Bun 1.4.4 代理与 WebSocket 实验（第二轮复审补充）**：
  - 使用真实 OMP 的 `transportFetch` 对接本地模拟代理：仅设 `PI_PROXY` 时，合成域名 `HTTP POST` 正常进入预期代理、携带代理认证并可流式读取模拟 SSE 响应；当同时存在 `PI_PROXY_MAGPIE` 时，请求优先进入供应商专属代理而绕过 `PI_PROXY`。
  - 直接调用真实上游 `ResponsesWebSocketConnection` 并令模拟代理对 `CONNECT magpie.gateway.omp.invalid:80` 返回 `501`：Bun 在代理建连阶段即报错，OMP 收到 `ResponsesWebSocketTransportError { reason: "socket-error", status: undefined }`，未能取得 HTTP `501`，不会立刻触发 `markSseOnly()`，而是进入 `recordConnectFailure()`（默认需连续两次失败才记住 SSE 模式）。
- **尚未验证的范围**：未登录真实 SSH 服务器，未在 WSL 跑模型，未对真实 Magpie 发起推理，也未在真实执行端验证已有运行中会话/子代理的撤销生效。第 9 节与第 10 节为后续 POC 门禁与验收计划。

## 2. 当前架构和三种联网模式

### 2.1 谁持有连接

| 阶段 | 当前职责及代码入口 |
| --- | --- |
| 选择执行目标 | [ExecutionTargets](../apps/renderer/src/workspaces/ExecutionTargets.tsx) 按目标管理客户端和工作区目录。[remoteTransport](../apps/renderer/src/workspaces/remoteTransport.ts) 按连接和上下文转发，工作区写入不会因掉线转回本机 |
| 准备环境 | [Desktop Main](../apps/desktop/src/main.ts#L509) 组装安装器、凭据库、连接管理和 Electron 系统代理解析。[manager](../apps/desktop/src/remote/manager.ts#L138) 持有配置、部署、附着和恢复。[channel](../apps/desktop/src/remote/channel.ts) 区分 SSH 与 WSL 启动 |
| 建立控制通道 | [transport](../apps/desktop/src/remote/transport.ts#L113) 核对协议、平台与预期包版本。[server](../apps/desktop/src/remote/server.ts#L89) 认证本地端点，限制同一实例的控制附着，拒绝其他所有者抢占。当前 [Remote 协议](../apps/desktop/src/remote/wire.ts#L7) 为 v3 |
| 建立网络通道 | [connected-services](../apps/desktop/src/remote/connected-services.ts#L13) 再附着一条通道，[服务端](../apps/desktop/src/remote/server.ts#L97) 校验它与当前控制连接的 attachment key、sequence 相符。控制通道下发网络模式和配置，网络通道承载反向打开的流 |
| 启动与执行 | [远端入口](../apps/desktop/src/remote/main.ts#L152) 设置独立 agent 目录，[Headless Host](../apps/desktop/src/remote/host.ts#L44) 提供工作区、文件、Git 和延迟启动的 Runtime。模型调用、工具执行与会话运行都可能依赖执行端状态 |
| 断开与恢复 | 网络通道意外关闭会触发控制连接重新同步（[connected-services](../apps/desktop/src/remote/connected-services.ts#L59)）。管理器优先重新附着原实例并更新 generation；远端 Headless Host 常驻不退出，只替换附着与网络流通道 |

目前 `NetworkStreams` 以 `network.open` 建流，流内有 data、credit、end、close。每条流已有 256 KiB 初始信用窗口（分块 48 KiB），打开请求超时 20 秒。将其复用于模型流量前，需明确以下四类传输边界：

1. **多流共享发送队列的聚合背压与 Base64 膨胀**：单流 256 KiB 信用窗口能限制单条流的无界积压，但 [network-stream](../apps/desktop/src/remote/network-stream.ts#L26) 将每个数据块 Base64 编码后走 JSON 帧（+33%，多图场景双重 Base64 约 +78%），多条并发子代理流共享同一条 [RemotePeer](../apps/desktop/src/remote/wire.ts#L9) 发送队列（`MAX_BUFFERED_BYTES = 32 MiB`）。一旦聚合待发字节超过上限，`RemotePeer` 会直接 [close 整个网络通道](../apps/desktop/src/remote/wire.ts#L99) 并连带断开控制连接。除单流信用外，必须补充**多流共享发送队列的聚合背压与并发配额**（中长期可评估为 `NetworkStreams` 引入二进制帧以消除 Base64 膨胀）。
2. **并发请求上限**：[RemotePeer](../apps/desktop/src/remote/wire.ts#L55) 限制在途 RPC 请求数不超过 64；`network.open` 的 20 秒超时仅覆盖建流握手，不能用作模型生成总时限。
3. **分阶段超时语义**：Node 的 `server.requestTimeout`（默认 300 秒）仅限制服务器接收完整客户端请求正文的时间，并不直接限制等待模型生成响应或长思考的时间。不要简单禁用 `requestTimeout = 0`，而应分别设定请求接收、建连、首包等待、流空闲与用户取消五类超时/中止策略（见第 5.3 节）。
4. **多流竞争与半关闭**：需单独验证并发子代理多流竞争、建流超时后迟到拨号以及单向半关闭（请求体写完后等待长 SSE 响应）行为。

### 2.2 公网出口与私有地址

下表适用于进入 Studio 代理的请求。绕过代理的外部 Shell、独立进程各有自己的网络行为。网络设置不构成系统级路由保证。

| 目标 | 远端优先 | 仅远端 | 仅本机 |
| --- | --- | --- | --- |
| 普通公网模型服务 | 执行端先拨号，特定建连错误时回退工作主机并记忆目标 | 执行端 | 工作主机 |
| 识别为回环或私有 IP 的目标 | 执行端 | 执行端 | 执行端 |
| 内置凭据 broker | 工作主机专用服务 | 工作主机专用服务 | 工作主机专用服务 |
| 已授权本机模型网关（拟新增） | 工作主机专用服务 | 工作主机专用服务 | 工作主机专用服务 |

1. [Host 环境](../apps/desktop/src/remote/host.ts#L49) 当前为 `PI_PROXY` 与标准 `HTTP_PROXY`/`HTTPS_PROXY`/`ALL_PROXY` 设置同一代理 URL，并设置 `NO_PROXY=localhost,127.0.0.1,::1`。OMP 启动时在主进程与子代理入口已安装 `installGlobalProxyFetch()`（[cli](../omp-patch/vendor/oh-my-pi/packages/coding-agent/src/cli.ts#L141)），所有推理请求统一经 [transportFetch](../omp-patch/vendor/oh-my-pi/packages/ai/src/utils/transport-fetch.ts#L38) 走代理；但上游 [getProxyForProvider](../omp-patch/vendor/oh-my-pi/packages/ai/src/utils/proxy.ts#L134) 会优先读取 `PI_PROXY_<PROVIDER>`，且 [cli](../omp-patch/vendor/oh-my-pi/packages/coding-agent/src/cli.ts#L148) 启动时会加载 agent 目录 `.env`。同时 [proxy.ts](../omp-patch/vendor/oh-my-pi/packages/ai/src/utils/proxy.ts#L24) 硬编码对回环与私有地址绕过代理。外部 Shell 工具（`curl`、`git`、`npm`）通常只读 `HTTP_PROXY`/`HTTPS_PROXY`、不读 `PI_PROXY`，而 OMP 进程内的全局 `fetch`（目录发现、OAuth 等）同样使用 `PI_PROXY`。
2. [远端代理](../apps/desktop/src/remote/network-proxy.ts#L93) 在公网出口选择前先处理 broker 和私有地址。远端优先按 host 与 port 记忆回退，仅在连接阶段尝试其他出口。HTTP 错误响应不会触发换路重发。
3. [工作主机出口](../apps/desktop/src/remote/local-network.ts#L14) 先排除私有目标，再过滤解析结果，最后使用直连、显式代理或系统代理。这里的“本机上游代理”是访问公网的代理，填入 Magpie 的模型接口无法建立模型映射。
4. “重新检查远端网络”调用 [network.reset](../apps/desktop/src/remote/ipc.ts#L131)，只清理[回退缓存](../apps/desktop/src/remote/network-proxy.ts#L92)。成功的普通代理连接才会报告出口，broker 与模型网关不污染公网出口报告。

SSH 使用系统客户端并设置 [ClearAllForwardings=yes](../apps/desktop/src/remote/platform.ts#L68)。WSL 使用同一套远端服务，当前[发行版配置](../apps/desktop/src/remote/manager.ts#L30)默认远端优先。设计在两种环境统一走通道执行授权，不依赖 WSL 的 `localhostForwarding` 或 `networkingMode=mirrored`。**需注意 WSL2 Mirrored 模式差异**：在 Windows 11 开启 `networkingMode=mirrored` 后，WSL 内**可通过 IPv4 回环（`127.0.0.1`）访问 Windows 主机服务**（按微软文档，该特性不支持通过 IPv6 `::1` 访问主机服务，并非完全共享同一网络栈）。因此用户在 WSL 选“停用”仍安全（配置不下发），但若选“使用远端同地址”且目标为 IPv4 回环，请求实际仍可能命中 Windows 工作主机服务。参见 [SSH 工作区](../docs/ssh-workspaces.md#L26) 与 [WSL 工作区](../docs/wsl-workspaces.md)。

### 2.3 哪些配置会跨机器与 OMP 的 `baseUrl` 敏感点

模型配置页面继续管理工作主机配置。快照读取 `models.yml`，当前展开了 `provider.apiKey` 的环境变量与 `!command` 并合并本机凭据快照，但**尚未处理 `provider.headers` / `models[].headers` 中的 `!command` 与环境变量**（[resolve-config-value](../omp-patch/vendor/oh-my-pi/packages/coding-agent/src/config/resolve-config-value.ts#L159)）。执行端把模型文件写入私有 agent 目录，并更新 `config.yml` 的 `model`、`modelRoles`、`disabledProviders`、`thinking`、`tier` 和 `broker`，保留其他设置。

OAuth 刷新经工作主机中继，刷新令牌留在工作主机；但[现有测试](../apps/desktop/test/remote-provisioning.test.ts#L45)明确覆盖了 API Key 复制。新增网关必须同时审查 YAML、模型级覆盖、模型级 `headers`、broker 视图、发现缓存以及已运行的模型对象。

OMP 多处行为依赖 `model.baseUrl` 的字面形态与稳定性，这是决定远端网关地址设计的关键约束：

1. **回环发现超短超时**：[discoveryProbeTimeoutMs](../omp-patch/vendor/oh-my-pi/packages/coding-agent/src/config/model-discovery.ts#L135) 只要看到 `127.*` / `localhost` / `::1` / `0.0.0.0`，就把探测超时压低到 **150ms–250ms**（非回环为 `10_000ms`）；若网关写成 `127.0.0.1`，跨 SSH 往返极易超时返回空目录。
2. **本地回环上下文启发式**：[当时的 append-only-context-mode](https://github.com/can1357/oh-my-pi/blob/a5f826f1852f60006122faf97da8a784dee50396/packages/coding-agent/src/config/append-only-context-mode.ts#L16) 对回环 `baseUrl` 默认启用 append-only 上下文，可能意外改变云端反代模型的行为。
3. **缓存与状态键受 `baseUrl` 影响**：Responses 状态链（[openai-responses](../omp-patch/vendor/oh-my-pi/packages/ai/src/providers/openai-responses.ts#L587)，注：对第三方供应商默认未必启用，见 [L553](../omp-patch/vendor/oh-my-pi/packages/ai/src/providers/openai-responses.ts#L553)）、引擎指纹缓存（[endpoint-detection](../omp-patch/vendor/oh-my-pi/packages/catalog/src/compat/endpoint-detection.ts#L289)）及模型目录缓存（[model-registry](../omp-patch/vendor/oh-my-pi/packages/coding-agent/src/config/model-registry.ts#L3830)，同时受配置 mtime、发现策略与 TTL 影响）均与 `baseUrl` 相关。保持同工作主机同目的地的逻辑地址稳定，可避免路由更新额外清空缓存或打断会话状态。
4. **路径拼接假设无前缀**：[endpointRootUrl](../omp-patch/vendor/oh-my-pi/packages/catalog/src/compat/endpoint-detection.ts#L100) 会剥离 `/v1` 拼根探测路径，[anthropic-client](../omp-patch/vendor/oh-my-pi/packages/ai/src/providers/anthropic-client.ts#L211) 拼 `/v1/messages`，[openai-responses](../omp-patch/vendor/oh-my-pi/packages/ai/src/providers/openai-responses.ts#L804) 拼 `/responses`、断流轮询 `GET /responses/{id}`（[L268](../omp-patch/vendor/oh-my-pi/packages/ai/src/providers/openai-responses.ts#L268)）与远程压缩 `POST /responses/compact`（[compaction/openai](../omp-patch/vendor/oh-my-pi/packages/agent/src/compaction/openai.ts#L439)）。把路由标识塞在 URL 路径前缀中极易引发拼接错位。

## 3. 产品行为与授权范围

### 3.1 用户看见的三个选择

工作主机从自己的受信配置提取候选，首次连接显示目标、供应商、协议、脱敏后的地址及凭据处理方式。新建 SSH、从项目列表重连、WSL 首次打开都经过同一套决定逻辑。没有候选时不弹窗。提供“暂时跳过”，允许继续使用文件、终端和无关模型，待确认项保持停用。

| 选择 | 模型请求到达哪里 | 对应配置及凭据 |
| --- | --- | --- |
| 使用本机网关 | 工作主机批准的回环服务 | 执行端使用带作用域隔离的稳定合成地址，无真实密钥落盘，工作主机注入上游凭据。提示执行端可消耗该供应商额度 |
| 停用（默认） | 两侧都不发该供应商的请求 | 不下发该供应商的配置和凭据，不参加发现或自动选模。历史引用保留并显示不可用原因 |
| 使用远端同地址 | 执行端按原地址直连 | 明示原有同步机制可能把该供应商 API Key 和相关配置写到执行端，经确认后沿用该路径。WSL 下补充提示：若启用了 WSL Mirrored 网络，IPv4 回环地址可能实际访问本机 Windows 服务 |

供应商是授权单位，目的地及认证边界集合是其范围。未勾选并保存表示记住“停用”，关闭对话框仅表示暂未决定。变更某一项时其他决定不变。连接设置可随时调整或撤销，删除连接时清理授权。只允许工作主机所有者授权，未来的普通 Web、手机和协作客户端只能看到其已获权限内的状态。

### 3.2 候选识别、作用域隔离与授权失效

- **回环范围与通配地址处理**：第一版自动识别显式 HTTP 或 HTTPS URL，回环范围为 `localhost`、IPv4 `127.0.0.0/8` 和 IPv6 `::1`。主机名在工作主机按回环解析，拨号限于回环结果；HTTPS 保留原主机名、校验证书。对用户本地常见误写的通配地址 `0.0.0.0` 与 `[::]`（OMP 的 [hosts](../omp-patch/vendor/oh-my-pi/packages/catalog/src/hosts.ts#L301) 与 `model-discovery.ts` 均视作本地地址），显式识别为本地候选并默认停用、提示改写为 `127.0.0.1` 或 `::1`（或明确确认），防止静默落回远端直连。局域网、自定义域名、Unix socket、运行时插件临时生成的地址首期不自动纳入。
- **未来演进预留**：虽然首期只自动识别本机回环地址，但底层网关路由数据结构（`GatewayBinding`、服务协议与转发器）**不写死为“仅回环”**，为后续扩展到“工作主机局域网模型服务”或“用户主动要求 API Key 绝不落盘到不可信远端的公网供应商”保留平滑升级空间。
- **目的地归一化与多模型认证边界**：以解析后的 scheme、host、有效端口、基路径、允许的 API 类型以及认证来源指纹识别目的地，处理 IPv6 方括号、尾斜杠和默认端口。同一供应商存在多个回环目的地，或**同一回环地址下不同模型配置了不同的模型级 `headers` / 认证信息**时，须明确模型与路由槽位的对应关系（为不同目的地+认证边界分配独立槽位）；无法明确分离认证、含 URL 用户信息或敏感查询参数时，提示修正或标为不支持。展示、持久化和日志均不使用原始带密 URL。
- **混合配置与单向信任源**：混用公网与回环、跨地址认证或无法确定最终地址时，首版暂停该供应商的本机共享并提示拆分，避免共享凭据到错误目标；其他供应商照常工作。仅从工作主机主动管理的模型源生成授权，执行端的项目设置、发现结果、重定向及工具参数不能增加共享地址。
- **目标连续性与跨工作主机隔离**：
  - 按 `(workHostId, targetId, remoteTargetId, providerId, endpointAndAuthDigest)` 保存决定并派生稳定合成域名的作用域摘要（`<scopeHash>`）。
  - 同一工作主机重命名显示名称、普通重连或同目的地轮换密钥时，作用域摘要不变，不重复询问也不改写模型逻辑地址。
  - **不同工作主机先后接管同一执行端**时，工作主机身份（`workHostId`）不同导致 `<scopeHash>` 不同：前一台工作主机断开后遗留运行中的会话请求旧合成域名，不会命中后接管工作主机的路由表。此外，需防范上游 [AgentSession](../omp-patch/vendor/oh-my-pi/packages/coding-agent/src/session/agent-session.ts#L19393) 按 `provider + modelId` 重新查找并重绑模型：即使发生模型目录刷新、上下文参数变化或会话恢复，前一台工作主机遗留的运行中任务也不能自动重绑到后接管工作主机的模型网关（该归属隔离纳入 P0-2 POC 强制验证）。
  - 更换连接参数（host/user/port/installRoot）、目标安装标识、供应商、路径或认证边界时使受影响授权失效。继续依赖系统 SSH `StrictHostKeyChecking=yes` 校验主机身份，并在远端状态目录首次初始化时写入轻量持久化 `target-id` 文件随 `hello` 返回（与每次启动变化的 `instanceId` 区分），用于识别 SSH 别名改指或 WSL 发行版重装。

### 3.3 一个可以直接演示的例子

同一工作主机同时打开三个执行目标，均存在名为 Magpie 的配置。操作其他目标不应改变已打开会话的路由。

| 执行目标 | 公网策略 | Magpie 决定 | 预期 |
| --- | --- | --- | --- |
| SSH A | 仅远端 | 使用本机网关 | 普通公网走 A，Magpie 走工作主机 |
| SSH B | 仅本机 | 使用远端同地址 | 普通公网走工作主机，Magpie 走 B 的 3425 |
| WSL Ubuntu（NAT / Mirrored） | 远端优先 | 停用 | 公网沿用现有策略，Magpie 不可用且无请求；若 WSL 在 Mirrored 模式改选“远端同地址”，UI 明确提示 IPv4 回环可能访问本机 Windows 服务 |

## 4. 技术取舍

### 4.1 宏观路线取舍

| 方案 | 能否解决案例 | 主要代价与结论 |
| --- | --- | --- |
| 修改环境变量或放宽通用代理 | 不完整 | OMP 与 SDK 主动绕过本机地址，普通代理缺少供应商级授权边界且引入 SSRF 风险。保留当前私有目标限制 |
| SSH 反向端口转发（`ssh -R`） | 同端口空闲时可用 | 需取消 `ClearAllForwardings=yes`，面临端口冲突与非模型接口暴露，WSL 无法复用。仅适合人工诊断 |
| 专用 TCP 字节隧道 | 能覆盖多种协议 | 端口上的管理接口也可能被访问，难以限定方法、路径和凭据。当前需求只授权模型接口 |
| 改用上游 `omp auth-gateway` / `pi-native` | 不能直接覆盖 `models.yml` | 上游 [auth-gateway-cli](../omp-patch/vendor/oh-my-pi/packages/coding-agent/src/cli/auth-gateway-cli.ts#L423) 显式设置 `ignoreLocalModelConfig: true` 忽略 `models.yml`；[pi-native-server](../omp-patch/vendor/oh-my-pi/packages/ai/src/providers/pi-native-server.ts#L131) 每个 delta 传完整 `partial` 导致跨 SSH 流量 $O(N^2)$，且 [auth-gateway/server](../omp-patch/vendor/oh-my-pi/packages/ai/src/auth-gateway/server.ts#L307) 会丢弃 `previous_response_id` 等字段。上游在 [metaharness/forwarder](../omp-patch/vendor/oh-my-pi/packages/metaharness/src/tb/forwarder.ts#L1) 也为 `models.yml` 供应商另建了轻量 HTTP 转发器 |
| **经现有网络通道转发受限模型 HTTP 请求** | **推荐** | 保持远端 Runtime 负责模型协议与工具，工作主机限定目的地、方法、路径并注入凭据，借鉴业界 JIT Credential Injection Proxy 模式与上游 `forwarder.ts` 最小配方 |

### 4.2 远端接入形态取舍

在“经现有网络通道转发受限模型 HTTP 请求”的路线下，远端 `models.yml` 指向工作主机转发器有三种接入形态：

| 维度 | 早期方案：`127.0.0.1:<随机端口>/r/<routeId>/v1` | **方案 A（首选）：`http://<slug>-<scopeHash>.gateway.omp.invalid/v1` + 复用 `RemoteNetworkProxy` + 内存路由表** | 方案 B（兜底）：固定端口 + `/p/<slug>-<scopeHash>/v1` + 内存路由表 + 环境变量引用 Token |
| --- | --- | --- | --- |
| 重连 / 路由轮换 | 每次重连轮换 `routeId`，需改写 `models.yml` 并刷新活跃会话 | **仅更新远端 Host 内存路由表**，同作用域重连不改写 `models.yml` | 同方案 A，仅更新内存路由表 |
| 临时凭据处理 | 优先留内存；若适配器不支持内存读取，则需退回受管文件并处理跨协议头差异 | **零落盘、跨协议统一**：复用 `PI_PROXY` 内存认证，`models.yml` 设 `auth: none`（需在 POC 核验） | 零落盘（`apiKey: OMP_STUDIO_GW_TOKEN`），但仍受各协议认证头格式差异影响 |
| 路径拼接与探测 | `/r/<routeId>/` 易被根路径拼接破坏或双 `/v1` | **路径 100% 与上游一致**，路由与作用域放在 Hostname 中 | `/p/<slug>-<scopeHash>/` 仍有被根路径拼接破坏的风险 |
| OMP 回环启发式 | `127.0.0.1` 触发 150–250ms 发现超时与 append-only 误判 | `.invalid` 走正常 `10_000ms` 跨网发现超时，不误触发本地启发式 | 需显式写入 `discovery.timeoutMs` 规避 250ms 超时 |
| 代理绕过风险 | 不依赖代理 | **须强制覆盖/清理 `PI_PROXY_<PROVIDER>`、agent `.env` 及显式 `fetch` 代理**，否则请求可能在 DNS 解析前被交给其他代理 | 不依赖 `PI_PROXY`，对绕过代理的扩展更稳 |
| Fail-Closed 安全 | 脱离入口仍是 `127.0.0.1` | 脱离所有代理后 RFC 6761 `.invalid` 必得 NXDOMAIN，不会误投执行端本地端口 | 脱离入口受本地端口状态影响 |
| 缓存与状态稳定性 | 重连换 `routeId` / 端口会改变 `baseUrl` 键 | 同工作主机同目的地重连**不主动变更逻辑地址**，不额外清空缓存与会话状态 | Host 不重启时稳定；重启换端口后逻辑地址会变化 |

**选型结论**：**首选方案 A**。第 9 节第一步的 6 项 P0/P1 POC 验证全部关键前提（尤其是 `PI_PROXY_<PROVIDER>` 覆盖、跨工作主机接管隔离、运行中撤销与 `auth: none` 兼容性）。若 POC 证实存在必须支持且绕过 `PI_PROXY` 的适配器，再降级至**方案 B**；两条路径共用工作主机转发器、授权模型、作用域槽位设计与内存路由表。

## 5. 建议架构

```mermaid
flowchart LR
  subgraph A["工作主机"]
    UI["连接设置"] --> Policy["授权记录与按目标配置生成"]
    Vault["本机配置和凭据"] --> Policy
    Vault --> Relay["无端口进程内模型 HTTP 服务"]
    Policy --> Relay
    Relay --> Magpie["Magpie 127.0.0.1:3425/v1"]
    Public["现有公网出口"]
  end
  subgraph B["SSH 或 WSL 执行端"]
    Host["Headless Host（清理 PI_PROXY_* / no_proxy）"] --> Proxy["RemoteNetworkProxy（内存路由表 + 双凭据）"]
    Host --> Runtime["OMP Runtime"]
    Runtime -->|"PI_PROXY · <slug>-<scopeHash>.gateway.omp.invalid"| Proxy
    Runtime -->|"HTTP_PROXY / PI_PROXY · 普通联网"| Proxy
  end
  Policy -->|"控制通道：配置版本 + 作用域路由表 + 脱敏 models.yml"| Host
  Proxy -->|"网络通道：model-gateway 服务流"| Relay
  Proxy -->|"公网走本机时"| Public
```

### 5.1 保留、重写与新增

| 模块 | 改动建议 |
| --- | --- |
| [manager](../apps/desktop/src/remote/manager.ts)、[transport](../apps/desktop/src/remote/transport.ts)、[server](../apps/desktop/src/remote/server.ts) | 保留部署、单控制附着、心跳和恢复。调整附着顺序使首轮 `network.configure` 与受控配置同步先于 `bootstrap`；在远端状态目录写入轻量持久化 `target-id` 随 `hello` 返回；补充能力声明与控制断连时的路由失效 |
| [host](../apps/desktop/src/remote/host.ts) | 启动远端 Headless Host 时清理所有继承的 `PI_PROXY_*` 与小写 `no_proxy`，为 `PI_PROXY` 与 `HTTP_PROXY` 分别注入独立内存凭据；明确受管 agent 目录环境不被外部 `PI_PROXY_*` 覆盖 |
| [local-vault](../apps/desktop/src/remote/local-vault.ts) | 保留本机原生凭据源。拆开“读取原始配置”“按目标生成脱敏快照与有效配置摘要”和“按请求解析真实凭据（覆盖 `apiKey` 以及 `provider`/`model` 级 `headers` 中的 `!command` 和环境变量）”。将共享的远端 broker 视图改为按目标与附着隔离 |
| [connected-services](../apps/desktop/src/remote/connected-services.ts)、[provisioning](../apps/desktop/src/remote/provisioning.ts) | 改为每条连接一个串行同步流程，统一首次连接、配置修改、授权变更与重新附着。按三类变化分别处理：仅网关路由/本机密钥变化走内存路由表、Broker 端点/凭据变化单独更新 broker 配置、模型有效配置摘要变化才重写 `models.yml` 并刷新 Runtime |
| [network-stream](../apps/desktop/src/remote/network-stream.ts)、[network-proxy](../apps/desktop/src/remote/network-proxy.ts)、[local-network](../apps/desktop/src/remote/local-network.ts) | 复用单流 256 KiB credit 窗口，新增**多流共享发送队列的聚合背压**与并发配额，防止多流叠加打爆 `RemotePeer` 32 MiB 缓冲导致控制连接断开。在 `RemoteNetworkProxy` 中分离 `PI_PROXY` 与 `HTTP_PROXY` 凭据、拦截 `*.gateway.omp.invalid` 并查内存路由表直走具名服务，完全不进入公网选路和回退缓存；原有公网私有地址筛选不变 |
| 拟新增的模型网关模块 | 工作主机负责候选识别与三态决定、作用域槽位生成、路由登记、HTTP 方法/路径约束、按请求凭据注入及无端口进程内 HTTP 转发器；执行端复用 `RemoteNetworkProxy` 持有内存路由表。先在 `apps/desktop/src/remote/` 按职责分文件，不新增独立守护进程 |
| [shared](../apps/desktop/src/remote/shared.ts)、[ipc](../apps/desktop/src/remote/ipc.ts) 和工作区 UI | 承载候选、首次确认和精简的供应商网关状态。Renderer 只传目标、候选引用与选择，不提交可拨号地址或取回密钥 |

工作区另有 Studio Connect 规划草案（`doc/omp-studio-connect-plan.md`，本次审查时尚未纳入 Git），提出将目标管理转移到常驻 Host。这里按其 P3a、P3b 的方向划分依赖，当前仍由 Electron 组装服务。模型网关核心只依赖 Node、已有通道和注入的配置与凭据源。将来由工作主机的 Host 接管这套对象和释放时机。桌面退出后是否继续可用，取决于连接持有者、凭据服务和 Magpie 是否都在运行。手机不会成为模型出口。

### 5.2 一次 Magpie 请求的具体路径（方案 A）

1. **配置识别与作用域槽位生成**：工作主机从源 `models.yml` 识别 `magpie` 的 `http://127.0.0.1:3425/v1`。经确认“使用本机网关”后，工作主机在当前附着下登记不可猜测、可撤销的 `(routeId, revision)`，关联确切的上游地址、基路径、允许 API 集合和凭据解析来源，并按 `(workHostId, targetId, remoteTargetId, providerId, endpointAndAuthDigest)` 派生稳定合成域名：
   `magpie-<scopeHash>.gateway.omp.invalid`（同一工作主机的不同独立连接、同一供应商的多个目的地或不同模型级认证 `headers` 均拥有各自确定性槽位）。
2. **下发脱敏配置与内存路由表**：
   - 控制通道向执行端下发 `provisioning.apply`：
     - 受管 `models.yml` 参照上游 [forwarder.ts](../omp-patch/vendor/oh-my-pi/packages/metaharness/src/tb/forwarder.ts#L15) 剥离 `baseUrl`、`apiKey`、`headers`、`authHeader`、`auth`、`transport`，为 `magpie` 写入稳定地址 `baseUrl: http://magpie-<scopeHash>.gateway.omp.invalid/v1`（保留原始基路径 `/v1`）及 `auth: none`；对静态 `models[]` 与 `modelOverrides` 显式写入 `preferWebsockets: false`（默认走 SSE）；**不包含端口号、不包含 `routeId`、不包含任何临时或真实密钥**。
     - 同步写入远端 `RemoteNetworkProxy` 的内存路由表：`magpie-<scopeHash>.gateway.omp.invalid → { routeId, revision }`。
   - **三类变化分流判定**：执行端保存上次成功写入的**脱敏后模型有效配置摘要**（覆盖模型参数、API、路径、模型列表/发现配置、`preferWebsockets` 与 `disabledProviders`）以及当前 broker 配置状态。仅网关路由或本机密钥轮换时只替换内存路由表；仅 broker 端点或令牌变化时单独更新 [provisioning](../apps/desktop/src/remote/provisioning.ts#L24) 的 broker 环境变量与 `config.yml` 中 `auth.broker`（不改写 `models.yml`）；仅当模型有效配置摘要变化时才原子重写 `models.yml` 并触发运行态刷新。
3. **远端代理拦截与隔离**：
   - 远端 Headless Host 启动时清除继承的 `PI_PROXY_*` 与 `no_proxy`，并为 `PI_PROXY` 与 `HTTP_PROXY`/`HTTPS_PROXY`/`ALL_PROXY` 分配两套独立内存密码（均不落盘）：仅 `PI_PROXY` 凭据允许路由 `*.gateway.omp.invalid`，普通 `HTTP_PROXY` 凭据只允许公网代理并拒绝 `.gateway.omp.invalid`。
   - OMP Runtime 经 `transportFetch` / `installGlobalProxyFetch` 按原 provider ID、模型 ID 和完整相对路径发出 `POST http://magpie-<scopeHash>.gateway.omp.invalid/v1/responses`，自动携带 `PI_PROXY` 的 `Proxy-Authorization`。
   - 远端 `RemoteNetworkProxy` 校验 `PI_PROXY` 凭据，剥离 `Proxy-Authorization` 等代理头，按 Hostname 命中内存路由表，打开专用服务流 `network.open({ service: "model-gateway", routeId, revision })`。执行端同端口即使运行着另一个 Magpie，也完全不会收到请求；若另一台工作主机先后接管此服务器，旧会话持有的 `<oldScopeHash>` 在新内存路由表中不命中而直接失败。
4. **工作主机最终校验、凭据注入与流式返回**：
   - 工作主机将收到的 `ByteStream` 直接交给**无监听端口的进程内 HTTP 服务**（不另开本地 TCP 端口），校验当前附着、`revision`、`routeId` 均有效，并按 API 白名单校验方法与相对路径（如 `POST /v1/responses`）。
   - 工作主机按已确认的配置实时解析并注入真实上游认证（`apiKey` 或该槽位对应的 provider/model 级 `headers` 中的环境变量/`!command`），将请求发往工作主机 `http://127.0.0.1:3425/v1/responses`（若上游为 HTTPS，在工作主机发起真实 TLS 并校验证书）。
   - 上游响应状态、允许的响应头、SSE 分块和结束信号沿原流背压返回。用户取消时双向关闭并中止上游请求。

本机模型配置始终保留原值。合成域名仅出现在执行端受管 `models.yml` 中，不回写本机模型编辑页、历史会话身份、配置导出或供应商图标来源。

### 5.3 请求、协议、超时与凭据边界

**工作主机执行最终授权。** 执行端只能按当前附着下已批准的 `(routeId, revision)` 打开流，不能传入任意 host、port 或完整上游 URL。按路由固定目标、每次请求独立校验、禁止跨路由复用上游连接，且不在工作主机新增任何监听端口。

- **代理优先级约束**：远端受管模型必须始终进入 Studio 管理的 `PI_PROXY`：远端 Host 启动期清除继承的 `PI_PROXY_*` 与 `no_proxy`，禁止外部环境变量劫持受管模型路由；POC 需明确核查 agent `.env`、显式 `fetch` 覆盖及子进程环境对代理选择的影响。
- **首批允许的 API 与完整路径清单**：
  - `openai-responses`（Magpie 必测）：`GET /v1/models`、`POST /v1/responses`、`GET /v1/responses/{id}`（断流恢复轮询，[openai-responses](../omp-patch/vendor/oh-my-pi/packages/ai/src/providers/openai-responses.ts#L268)）、`POST /v1/responses/compact`（远程压缩，[compaction/openai](../omp-patch/vendor/oh-my-pi/packages/agent/src/compaction/openai.ts#L439)）。路径均相对已确认的 `basePath` 归一化匹配，禁止路径穿越（`..`、编码斜杠）。
  - `openai-completions`：`GET /v1/models`、`POST /v1/chat/completions`。
  - 其他协议（原生 Ollama、Anthropic Messages、音视频等）按实际适配器验证后再加入白名单，未验证前标为待支持。
- **首期 SSE 优先，关闭受管模型 WebSocket 偏好**：
  - 经 Bun 1.4.4 实测，代理直接对 `CONNECT` 返回 `501` 时，Bun 不会把 HTTP 状态码透传给 OMP（仅得到 `socket-error / status: undefined`），无法一次触发 `markSseOnly()` 而会经历两次握手失败抖动（[openai-responses](../omp-patch/vendor/oh-my-pi/packages/ai/src/providers/openai-responses.ts#L925)）。
  - 因此首期不对受管模型开放 WebSocket，直接在受管 `models.yml` 的 `models[]` 和 `modelOverrides` 中写入 `preferWebsockets: false`（[responses-websocket](../omp-patch/vendor/oh-my-pi/packages/catalog/src/compat/responses-websocket.ts#L8)、[models-config-schema-bundle](../omp-patch/vendor/oh-my-pi/packages/coding-agent/src/config/models-config-schema-bundle.ts#L305) / [L368](../omp-patch/vendor/oh-my-pi/packages/coding-agent/src/config/models-config-schema-bundle.ts#L368)）。由于 `preferWebsockets` 尚不在 provider 顶级 schema，对于纯动态发现且目录规则开启 WS 的模型，POC 需单独验证其实际行为（必要时在远端代理或 Runtime 侧兜底处理，或首期明确限制）。
- **HTTP 头与内容编码一致性**：
  - 拒绝通用 `CONNECT` 任意转发、管理端点和越出基路径的请求；不自动跟随重定向（`redirect: "manual"`），不把可诱导客户端改投的 `Location` 交回 SDK。
  - 每一跳重新处理 `Host`、hop-by-hop 头（`connection`、`proxy-authorization`、`proxy-connection`、`keep-alive`、`te`、`upgrade`、`transfer-encoding`）和消息长度。
  - **严格区分传输实现与 `content-encoding`**：若工作主机使用 `node:http` / `node:https` 透传原始未解压字节流，可原样保留上游 `content-encoding` 与 `content-length`；若使用 `fetch`（自动透明解压），则必须参照上游 [forwarder.ts](../omp-patch/vendor/oh-my-pi/packages/metaharness/src/tb/forwarder.ts#L26) 剥离 `content-encoding`、`content-length`、`transfer-encoding`、`connection`。建议工作主机统一用 `node:http` / `node:https` 透传，以便精确控制各阶段超时和 TLS `servername`。
- **分阶段超时策略（替代笼统关闭 `requestTimeout`）**：

| 超时类型 | 控制对象 | 设计要求 |
| --- | --- | --- |
| 请求接收超时 | 客户端上传图片、长上下文请求正文 | 保留有界超时（如合理的 `server.requestTimeout` + `headersTimeout`），防止慢速上传无限占槽，不强制设为 `0` |
| 建连超时 | `network.open` 握手及工作主机拨号上游 | 保持短超时（如 10s–20s），快速暴露通道或本地服务未启动 |
| 首包超时 | 等待模型开始输出响应头 / 首个 SSE 事件 | 覆盖高思考模型长等待（交由 OMP 适配器看门狗主导，网关层不以 300s 误杀） |
| 流空闲超时 | SSE 传输中途长时间无新字节 | 与首包超时分开配置，保持连接健康与异常检测 |
| 用户取消 | 主动中止正在进行的推理 | 立即双向销毁 `ByteStream` 并 `abort` / `destroy` 工作主机上游请求 |

- **凭据注入与隔离**：
  - 工作主机按槽位对应的已确认配置注入真实 `apiKey` 与 provider/model 级 `headers`（含 `!command` 与环境变量实时解析）。执行端传来的 `authorization`、`x-api-key`、`proxy-authorization`、`cookie` 与转发链头一律丢弃，不得透传给本地服务。
  - 禁止把含密的供应商或模型级 `headers`、`apiKey`、`!command` 原文、URL 查询密参复制到本机网关的远端配置。无法分离认证的模型明确标为不支持。
  - 只在需要时解析凭据：停用项不执行 `!command`，不进入 broker 快照、刷新、用量和禁用列表；网关项的真实凭据同样从这些远端视图排除；工作主机校验凭据 ID 所属供应商。无关公网供应商及显式“使用远端同地址”保持现有同步规则（对远端同地址中包含本机 `!command` 的 `headers`，明确提示不会跨机执行本机命令）。
- **执行账户信任边界**：分离 `PI_PROXY` 与 `HTTP_PROXY` 凭据只能防止只读 `HTTP_PROXY` 的部分外部 Shell 工具误触模型网关——需明确 OMP 进程内全局 `fetch`（目录发现、OAuth 等）同样使用 `PI_PROXY`，且拥有同一执行端 OS 账户控制权的恶意程序仍可读取进程环境并使用已授予的推理能力。授权界面必须清楚说明额度、输入及输出会经过哪些机器。
- **多流聚合背压与过载保护**：禁止整段缓存请求体与响应体；在保留现有单流 256 KiB credit 窗口基础上，按目标限制并发模型流数量，并增加**多流共享同一 `RemotePeer` 发送队列时的总在途字节聚合背压**，防止大图或多子代理并发触发 `32 MiB` 缓冲上限连带断开控制通道。

## 6. 接口与同步时序

### 6.1 建议的最小契约

沿用现有 Remote 协议和 Desktop 目标管理 API。新增能力 `modelGateway.v1`，由支持完整约束的执行端在认证后的 `hello` 中声明（同时在 `hello` 返回持久化 `remoteTargetId`）。

```ts
type GatewayChoice = "disabled" | "on-host" | "on-target"

type GatewayDecision = {
  workHostId: string        // 工作主机持久化标识
  targetId: string          // 连接 ID
  remoteTargetId: string    // 远端状态目录持久化的轻量安装标识
  providerId: string
  endpointDigest: string    // 覆盖目的地集合与认证边界摘要
  choice: GatewayChoice
}

type GatewayBinding = {
  providerId: string
  gatewayHost: string       // 作用域隔离的稳定合成域名，如 "magpie-<scopeHash>.gateway.omp.invalid"
  routeId: string           // 每次附着/路由变更签发的不可猜测路由标识
  api: string
  basePath: string
}

type NetworkDestination =
  | { service?: undefined; host: string; port: number }
  | { service: "broker" }
  | { service: "model-gateway"; routeId: string; revision: number }
```

以上是逻辑契约。当前 [network.open](../apps/desktop/src/remote/network-stream.ts#L60) 对全部服务要求 `host`、`port`，需升级为按 `service` 判别分支：旧 broker 对端仍按原形状通信，协商 `modelGateway.v1` 后才允许 `service: "model-gateway"`，未知服务一律拒绝，绝不进入公网拨号。

| 流向 | 拟新增或扩展的操作 | 必要语义 |
| --- | --- | --- |
| Renderer → 工作主机 | `gateway.candidates`、`gateway.decide` | 返回脱敏候选及候选版本号，保存决定时核对版本，避免用户确认期间配置已改变 |
| 工作主机 → 执行端控制通道 | `provisioning.apply` 携带 `revision`、`configDigest`、`broker` 配置、受限模型配置、停用集合与 `bindings` | 完整替换上一版内存路由表，缺席项按撤销处理；分别按三类变化执行更新——内存路由表、broker 配置（`auth.broker` 及环境变量）、以及仅在 `configDigest` 变化时重写 `models.yml` 并刷新 Runtime；返回 `{ applied: true, revision, brokerUpdated: boolean, configWritten: boolean, runtimeRefresh: "not-needed" \| "applied" \| "pending-verification" }` |
| 执行端 → 工作主机网络通道 | `network.open` 的 `model-gateway` 分支 | 附着身份、`revision`、`routeId` 同时有效才可开流。每个请求独立计数、聚合背压与取消 |
| 工作主机 → Renderer | 扩展 `RemoteConnectionStatus` 的精简供应商网关状态 | 每项含脱敏目标、三态选择、当前状态（`ready` / `unreachable` / `disabled` / `pending`）与简明错误码，语言随 UI 实时切换 |

### 6.2 首次连接、重连与运行中生效

```mermaid
sequenceDiagram
  participant U as 工作主机用户
  participant H as 连接管理器
  participant R as 执行端 Host
  participant M as 远端 Runtime
  H->>R: 控制附着与能力协商（含 remoteTargetId）
  R-->>H: 实例、能力 modelGateway.v1、remoteTargetId
  H->>R: 绑定同一附着的网络通道
  H->>H: 从工作主机模型源计算候选、作用域槽位和已有决定
  opt 存在新增或变化候选且有交互窗口
    H->>U: 确认各供应商决定（本机网关 / 停用 / 远端同地址 / 跳过）
    U-->>H: 保存决定
  end
  H->>H: 收回失效路由，签发新 routeId 与受限凭据视图
  H->>R: network.configure + provisioning.apply（先于 bootstrap）
  R->>R: 原子替换内存路由表；按需独立更新 broker 配置；仅 configDigest 变化时重写 models.yml
  opt Runtime 已运行且存在配置/停用集合变化
    R->>M: 刷新运行中目录与停用策略（含直连模型失效校验）
  end
  R-->>H: 回执 { applied, revision, brokerUpdated, configWritten, runtimeRefresh }
  H->>R: bootstrap（读取工作区与会话快照）
  H->>U: 展示工作区与实际可用的模型状态
```

1. **首轮同步前置到 `bootstrap` 之前**：调整 [manager.#attach](../apps/desktop/src/remote/manager.ts#L326) 时序，先完成网络通道绑定、`network.configure` 和首轮 `provisioning.apply`，再执行 `bootstrap`。执行端在首次收到合法 `provisioning.apply` 前，代理层对所有 `*.gateway.omp.invalid` 请求返回不可用。**注**：前置同步只能保护冷启动与新会话，无法独自拦截 `bootstrap` 之前已在运行的旧任务对历史直连地址（`127.0.0.1`）的访问，后者必须由第 4 条运行中隔离机制覆盖。
2. **每目标串行提交与附着绑定**：每个目标串行处理初始快照、文件监听、授权变化和重连；先订阅再计算快照，处理期间有更新则合并至下一轮。控制通道断开或被新附着替换时，工作主机与远端代理立即失效旧附着的全部路由，过期的 `revision` 不能覆盖新状态。
3. **快慢路径按三类变化分流（区分模型配置与凭据服务）**：

| 变化类型 | 处理方式 |
| --- | --- |
| 网关路由或本机密钥变化 | 仅更新远端内存路由表（新 `routeId` / 新 `revision`），不改写 `models.yml` 或 `config.yml`，不主动变更逻辑地址，也不额外清空模型缓存与会话状态 |
| Broker 端点或凭据变化 | 单独更新 [provisioning](../apps/desktop/src/remote/provisioning.ts#L24) 的 broker 环境变量与 `config.yml` 中的 `auth.broker`，不重写 `models.yml`、不触发模型目录缓存抖动 |
| 模型有效配置变化（`configDigest` 变化） | 原子重写 `models.yml` 及 `config.yml` 对应项并刷新已运行的 Runtime；不得杀掉正在执行的任务来刷新配置 |
4. **运行中隔离与撤销验证（区分两类旧模型）**：
   - **本机网关模型被撤销**：工作主机同步阻断新请求并中止在途流，执行端收到控制通知后立即从内存路由表移除该槽位；即便 Runtime 暂未完成目录刷新，后续请求也无法到达工作主机或执行端本地端口。
   - **历史直连 / 远端同地址模型改为停用**：由于已运行会话/子代理/定时任务内存中可能仍持有 `127.0.0.1` 直连模型对象（绕过代理），仅靠写入 `models.yml` / `disabledProviders` 并调用 [models.available.refresh](../omp-patch/overlay/packages/coding-agent/src/studio/services/model-roster-service.ts#L238)（内部 [refreshScopedModels](../omp-patch/vendor/oh-my-pi/packages/coding-agent/src/session/agent-session.ts#L9840) 会吞掉刷新异常）**不足以证明**所有活跃会话、子代理和定时任务已同步失效。须在 POC 独立验证实际生效链路；若现有刷新不能保证运行中 `disabledProviders` 重载与旧直连模型拦截，允许增加小范围类型化 Runtime Bridge 刷新/失效操作。

## 7. 断线、撤销、迁移与回退

| 事件 | 要求 |
| --- | --- |
| 工作主机网关未启动 | 仅该供应商不可用，提示检查工作主机服务。无请求到达执行端同地址。用户可手动测试/重试，不自动发起推理 |
| 网络中断或控制附着被替换 | 工作主机同步撤销该附着的路由与凭据视图、关闭在途流；执行端感知断连或新附着后立即清空旧路由表并拒绝新请求。断线不等于远端任务已结束 |
| 同一工作主机重连或 Host 重启 | 保留用户决定，核对 `remoteTargetId`、能力和地址。按新附着签发 `routeId` 写入内存路由表（Host 重启或 `configDigest` 变化时同步受管文件）；不主动变更逻辑地址，其他连接不受影响 |
| 不同工作主机先后接管同一执行端 | 因 `workHostId` 变化导致 `<scopeHash>` 不同，前一台工作主机遗留会话持有的旧域名不在新路由表中，立即拒绝，绝不误用新工作主机的网关与额度 |
| 用户撤销或地址变化 | **工作主机收到撤销后同步阻断新请求并中止在途流，执行端收到控制通知后立即失效内存路由表**并更新受管配置与运行态。显示中止原因，提示已发送内容与可能费用无法撤回 |
| 上游 401、429、5xx 或流中断 | 保留可识别的错误类别。网关层绝不重放、绝不换路。区分“未送达”与“流中断（结果未知）”，并在真实适配器上确认不与 OMP 自身重试叠加 |
| 工作主机退出、WSL 停止、连接删除 | 释放对应监听、订阅和流。删除连接时移除授权决定。离线执行端无法即时清除的旧文件在下一次受控连接时覆盖清理 |

**已有用户迁移。** 首次升级识别到旧连接的回环候选时，不从 `networkMode` 猜测意图：确认前默认停用，提供“使用远端同地址”保留原场景。无界面的自动重连不弹阻塞式窗口。既有连接可能已把真实密钥写到执行端，启用新策略只能停止后续分发并覆盖受管文件，无法证明所有历史副本已删除——界面需给出清理说明及必要时轮换密钥的提示，不改用户项目内配置。

**版本错配。** 现行 [transport](../apps/desktop/src/remote/transport.ts#L115) 已强校验 `REMOTE_PROTOCOL_VERSION` 与 `expectedBundleVersion`，版本不一致时本就会要求重连更新远端 Host，因此不引入跨大版本双向降级状态机。只需守住底线：若握手对端未声明 `modelGateway.v1` 且工作主机存在回环候选，则禁止下发旧格式带回环地址的 `models.yml` 并提示升级远端 Host；无回环候选时保持原流程。

## 8. 界面、诊断与隐私

- **统一配置入口**：SSH 连接设置和 WSL 发行版菜单共用“本机模型网关”管理区域。首次确认与日后编辑展示同样的目标、供应商和三种决定。现有模型配置页仍编辑工作主机源配置，另行显示当前目标下的可用状态。
- **状态清晰、不做过度监控**：工作位置菜单分开展示“公网出口策略 / 最近代理出口”与“模型网关摘要”（如已启用数量和异常项）。单个供应商仅展示精简状态（`已连接本机` / `本机服务不可达` / `已停用` / `使用远端同地址`）和简明错误原因，首期不为每个供应商单建延迟图表或独立探测子系统；连通性复查复用现有模型测试/目录刷新入口，且通过时表述为“模型目录可访问”，不承诺推理必然成功。
- **结构化日志与隐私**：状态与错误码来源于工作主机结构化数据。日志严禁记录请求正文、响应片段、完整带密 URL、敏感头、代理密码、路由标识和认证文件内容。
- **本地化与预览隔离**：文案遵循 [本地化约定](../docs/localization.md)。预览开关下只使用 Renderer fixture，操作不写入真实授权；关闭预览只用真实状态，两种模式均验证同页 `zh → en → zh` 切换且草稿与选择不丢失。

| 场景 | 中文示例 | English |
| --- | --- | --- |
| 两条路径并存 | 公网走远端 · Magpie 走本机 | Internet via remote · Magpie via this computer |
| 首次未确认 | Magpie 已停用，等待确认 | Magpie is disabled pending confirmation |
| 使用远端同地址 | 使用远端同地址，可能同步 API 密钥 | Use the same address on the remote host. The API key may be synced. |
| WSL Mirrored 提示 | WSL 若启用镜像网络，IPv4 回环可能实际访问本机 Windows 服务 | With WSL mirrored networking, IPv4 loopback addresses may reach services on this Windows computer. |
| 工作主机拒绝连接 | 无法连接本机 Magpie，请检查服务是否启动 | Cannot connect to Magpie on this computer. Check that the service is running. |
| 流中断 | 模型连接已中断，请求可能已送达 | Model connection lost. The request may have reached the provider. |

## 9. 开发前 POC 门禁与实施顺序

### 9.1 正式开发前必须完成的 6 项 POC

在进入正式功能开发前，参照上游 [forwarder.ts](../omp-patch/vendor/oh-my-pi/packages/metaharness/src/tb/forwarder.ts) 的最小脱敏配方，完成以下 6 项端到端 POC 实证（若某项揭示方案 A 存在不可调和的适配器限制，再切换至方案 B 或评估小范围 Runtime 接入）：

| 优先级 | 验证项目 | 通过标准 |
| --- | --- | --- |
| **P0** | 模型请求始终进入预期的 Studio 网关 | 核验远端 Host 清理 `PI_PROXY_*` / `no_proxy` 后，存在外部 `PI_PROXY_<PROVIDER>`、agent `.env`、显式 `fetch` 配置及子进程时，受管模型仍 100% 命中 Studio 网关；同时核验 `auth: none` 在已有本机/broker 凭据、模型发现与推理三条路径下均不误读旧凭据 |
| **P0** | 不同工作主机先后接管同一执行端时授权隔离（含模型重绑与运行中任务归属） | 模拟工作主机 A 授权 Magpie 后断开（保留运行中会话），工作主机 B 接管同一执行端并授权自己的 Magpie：A 遗留会话访问旧 `<scopeHash>` 域名立即被拒；**即使 B 接管后发生模型目录刷新、上下文参数变化或会话恢复**（[AgentSession](../omp-patch/vendor/oh-my-pi/packages/coding-agent/src/session/agent-session.ts#L19393) 按 `provider + modelId` 重绑路径），A 遗留任务也不能自动绑定 B 的模型网关；B 自身新建/授权的请求仅命中 B 的 Magpie |
| **P0** | 已运行会话、子代理、定时任务的撤销生效 | 分别验证“本机网关 → 停用”与“历史直连 / 远端同地址 → 停用”两条路径下，已运行会话、子代理和定时任务均无法继续发出请求；明确现有 `models.available.refresh` 是否足够或是否需要小范围 Runtime Bridge 接入 |
| **P1** | 真实 Magpie 的目录发现、推理、流式响应和取消 | 工作主机无端口进程内 HTTP 转发器双工流生命周期稳定，真实 Magpie 完成目录发现、最小流式推理与主动取消（上游与流双向释放），双端同端口 3425 仅工作主机收到请求 |
| **P1** | SSE 优先策略、断线重连和会话状态保持 | 受管模型配置 `preferWebsockets: false`（并核验动态发现模型场景）直接走 SSE 无失败握手抖动；同一工作主机短暂断线重连不主动改写逻辑地址，不因路由更新额外清空缓存与会话状态 |
| **P1** | 大图片、多代理并发及慢消费者背压 | 多子代理并发 + 大图片请求在慢消费者下受单流信用与多流聚合发送队列背压控制，不触发 `RemotePeer` 32 MiB 溢出断连，且心跳与 broker 保持可用 |

### 9.2 正式开发顺序

| 顺序 | 独立交付物 | 进入下一步的条件 |
| --- | --- | --- |
| 1. 完成 9.1 全部 POC | 6 项 P0/P1 实证结论与必要的边界定型（方案 A vs 方案 B、是否需要小范围 Runtime Bridge 撤销刷新） | 全部 P0 与 P1 POC 产出可复现证据，未决风险闭环 |
| 2. 按目标授权与配置生成 | 候选识别（含 `0.0.0.0` / `[::]`、多端点与模型级 `headers` 槽位）、作用域 `<scopeHash>`、三态决定、脱敏 `models.yml` 及 `configDigest` 生成、按目标隔离的 broker 视图与旧连接迁移 | 两个并发目标及先后接管工作主机的快照、槽位、broker 互不串用；停用项不触发密钥解析、不执行 `!command`、不参与发现 |
| 3. 通道服务与生命周期 | `modelGateway.v1` 能力与 `remoteTargetId`、附着时序前置（先同步再 `bootstrap`）、远端环境 `PI_PROXY_*` / `no_proxy` 净化、`RemoteNetworkProxy` 双凭据与内存路由表、工作主机无端口 HTTP 转发器、分阶段超时与多流聚合背压、即时撤销与快慢路径同步 | 重连按 `configDigest` 走快路径；撤销双端按预期阻断；大图/并发慢消费不触发控制通道断连；公网代理与原有 broker 回归全过 |
| 4. 产品接入 | SSH 与 WSL 首次确认、连接设置管理、精简状态展示、WSL Mirrored 提示、双语及预览隔离 | 从侧栏重连和新建工作区均遵守选择；真实与预览数据互斥；同页 `zh → en → zh` 无状态丢失 |
| 5. 实机与迁移验收 | 旧连接升级验证、多平台及 WSL NAT/Mirrored 实机验收、更新用户文档 | 第 10 节验收矩阵留存实际证据，明确列出尚未支持的协议与平台 |

若 POC 确认无需改动 Runtime，优先避免无关的 OMP 补丁与 Runtime 发版；若 P0-3 等实证表明确需小范围 Runtime Bridge 接入，按 [OMP 补丁流程](../omp-patch/README.md) 通过 vendor 编辑与 `omp:patches:regen` 回收并独立评审协议与 Runtime 版本。

## 10. 验收矩阵

使用两个可区分来源的测试服务，一个在工作主机，一个在执行端，均监听各自回环的 3425。记录每侧收到的请求次数、方法、脱敏路径、请求头、首块到达、取消和关闭。用合成凭据比对隔离结果，日志中不输出实际密钥值。

| 编号 | 场景 | 通过条件 |
| --- | --- | --- |
| A1 | SSH 与 WSL 分别首次连接，存在多个供应商 | 仅首次或目的地/认证边界变化时确认。未选和跳过均无模型请求，其他工作区操作正常；冷启动与 `bootstrap` 前无未授权模型请求发出 |
| A2 | 三种公网模式 × 三种网关决定（含 WSL NAT 与 Mirrored） | 每种模式下，本机网关只命中工作主机，停用两边均为零，SSH 下远端同地址只命中执行端；普通公网请求仍遵循原策略；WSL Mirrored 下明确提示 IPv4 回环共享语义（且确认不支持 IPv6 `::1`） |
| A3 | IPv4、IPv6、localhost、`0.0.0.0`、HTTPS 本地服务、带路径前缀与模型级不同 `headers` | 路径 100% 保留无双 `/v1` 或前缀丢失；`0.0.0.0`/`[::]` 正确识别并拦截误投；多回环目的地及同地址下不同模型级 `headers` 分别映射到独立作用域槽位；认证与 `!command`/env 仅在工作主机解析注入 |
| A4 | `openai-responses` 发现、流式工具调用、取消、断流恢复、压缩与 SSE 优先 | 覆盖 `GET /v1/models`、`POST /v1/responses`、`GET /v1/responses/{id}`、`POST /v1/responses/compact`；受管模型直接走 SSE 无 WS 握手失败抖动；首块在结束前到达，取消双向释放上游与流；大图片与多代理并发在慢消费下受聚合背压控制，不触发 32 MiB 断连 |
| A5 | 上游不可用、401、429、5xx、重定向、压缩响应、分阶段超时与流中掉线 | 不换目标、不跟随重定向、不二次解压破坏 `content-encoding`；请求接收、建连、首包、空闲与取消超时分别按预期生效；区分未送达与流中断；核对上游计数，网关层无额外重发 |
| A6 | 多目标并发（SSH A / SSH B / WSL）+ 多工作主机先后接管同一执行端 | 单独改动、撤销或断开 A 不改变 B 与 WSL；同一工作主机下独立连接因 `targetId` 不同保持槽位隔离；工作主机 A 断开后工作主机 B 接管同一服务器时，即便发生目录刷新、上下文参数变化或会话恢复，A 遗留任务均不能自动绑定 B 的网关或取得 B 的凭据 |
| A7 | 活动会话、子代理、自动角色、定时任务与运行中撤销/修改 | 工作主机同步阻断新请求并中止在途流，执行端收到通知后立即失效内存路由表；“历史直连 / 远端同地址 → 停用”路径下运行中会话、子代理与定时任务均停止访问旧直连地址；停用项不被重新发现；迟到同步不覆盖新 `revision` |
| A8 | 断网重连、Host 重启、工作主机退出、WSL 停止 | 同一工作主机、同一授权目的地短暂断线重连按三类变化分流：仅路由变化走内存快路径，仅 broker 令牌/端点变化单独更新 `auth.broker` 不重写 `models.yml`；不主动变更逻辑地址，不因路由更新额外清空缓存与会话状态；旧附着 `routeId` 立即失效，未完成推理不由网关重发 |
| A9 | 旧连接含密配置升级、缺能力对端、配置写入中断 | 首次升级默认停用旧回环项并给出清理/轮换提示；对端缺 `modelGateway.v1` 且存在回环候选时不发旧快照并提示升级；写入异常时保持受控停用态 |
| A10 | 接口边界、代理覆盖防线、凭据隔离、日志和预览 | 存在远端 `PI_PROXY_<PROVIDER>` / `no_proxy` 时受管模型仍命中 Studio 网关；`auth: none` 不误读旧凭据；非白名单接口不被转发；远端 `models.yml` 与 broker 结果无真实密钥、无临时令牌；普通 Shell 工具仅持 `HTTP_PROXY` 无法访问 `.gateway.omp.invalid`；日志脱敏；预览操作不写真实授权 |
| A11 | 双语、同页切换、目标切换、故障后复用模型测试复查 | 预览与真实模式分别完成 `zh → en → zh`。选择保留，目标状态准确，公网出口与模型网关状态不互相覆盖 |

优先扩展 [remote-network](../apps/desktop/test/remote-network.test.ts)、[local-network](../apps/desktop/test/local-network.test.ts)、[remote-provisioning](../apps/desktop/test/remote-provisioning.test.ts) 和 [remote-manager](../apps/desktop/test/remote-manager.test.ts) 的行为用例。实现阶段按仓库约定选择 desktop、renderer 和所涉及包的检查切片，核对核心名单是否覆盖专项测试。协议能力变化补跑 `npm run test:tooling`。

实机记录至少覆盖 Windows 工作主机到 Linux SSH、Windows SSH、WSL2（NAT 模式）与 WSL2（Windows 11 Mirrored 模式），补充 macOS Apple Silicon 与 Linux x64 工作主机的 SSH 验证。记录 Host 与 Runtime 版本、协议类型、目标组合、测试结果和未验证范围。最后使用真实 Magpie 做一次经授权的最小推理，单独记录模型目录与推理结果。
