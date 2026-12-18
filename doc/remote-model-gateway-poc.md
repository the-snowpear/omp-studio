# Model Gateway v1 隔离实验

**结论**　采用[评审定稿](remote-model-gateway.md)第 4.2 节的方案 A。两种首发适配器都能经已有代理转发。单靠工作主机和执行端代理无法阻止旧会话重绑及旧直连对象继续发送请求，因此增加了小范围 Runtime 刷新与逐次发送检查。结果、代码落点和未覆盖的实机环境见[验收记录](remote-model-gateway-acceptance.md)。

## 实验环境与复现

首轮在 Studio `9ed7d2a2` 加本机架构迁移与仓库清理快照、OMP `a5f826f1` / `studio.35` 上完成。原型实验保存在提交 `5f4078f8`。最终代码在包含原迁移的 `c716035c` 上集成，使用同一 OMP 上游和 `studio.39`。本次机器为 Windows x64，Node 24.13.0，Bun 1.4.4。

先按 [Runtime 维护说明](../omp-patch/README.md) 安装依赖、准备对应平台的原生模块并应用本分支 overlay。以下命令在仓库根目录执行。如另有已经铺好相同版本补丁的目录，可以通过 `OMP_POC_VENDOR` 指向它。

```powershell
node .tools/build-cache/run.cjs npm run check -- --only desktop --suite remote-network.test
node .tools/build-cache/run.cjs node scripts/model-gateway-poc/run.mjs
node .tools/build-cache/run.cjs node scripts/model-gateway-poc/pressure.mjs
```

[控制脚本](../scripts/model-gateway-poc/run.mjs) 在 `127.73.1.1`、`127.73.1.2`、`127.73.1.3` 的 3425 端口分别模拟工作主机 A、B 和执行端。模型和代理替身监听端口，工作主机转发器不监听。使用临时 agent 目录、合成凭据、限定目标的 fetch 和拨号函数。[Runtime 脚本](../scripts/model-gateway-poc/runtime.mjs) 由独立 Bun 进程加载真实 OMP 源码，同时运行无保护对照和受管分支。退出后关闭服务，移除实验目录。

## 六项决策证据

| 实验 | 未加约束时的观察 | 正式链路复测 |
| --- | --- | --- |
| P0-1 代理与凭据 | 清理继承变量后，agent 的 `.env` 可重新引入 `PI_PROXY_MAGPIE`。带与不带显式 proxy 的两次请求均在诱饵代理得到 403。真实 ModelRegistry 在 `auth: none` 下仍能取到本地 AuthStorage 和 RemoteAuthCredentialStore 的旧 key。 | 使用正式 Host 环境初始化，同时在 `.env` 配置通用与专属代理。目录发现、显式 fetch、子进程、推理、轮询和压缩都未增加诱饵请求。旧凭据命中 0，标准代理凭据访问网关返回 403。 |
| P0-2 工作主机接管 | 同一 `magpie/probe` 在目录刷新中从 16,000 变为 32,000 上下文窗口，原 AgentSession 自动改用 B 的地址。 | A、B 各自完成一次真实适配器调用。切换后旧域名被拒。A 的在途会话在刷新和扩展上下文变更后保留旧地址，查找及最后发送均受限。用 SessionManager 写入 A 的真实工具调用历史，再通过 `AgentSession.switchSession` 恢复，拒绝跨属主选择，B 新增请求 0。 |
| P0-3 运行中撤销 | 调用 `StudioModelRosterService.refreshAll` 后，主会话、子 AgentSession、PromptScheduler 持有的旧直连对象仍返回 200/200/200。旧合成域名在原型返回 502，在正式代理返回 403。补测发现 V1 压缩绕过流式入口，旧直连访问计数从 4 升至 5。 | 在 `studio.modelGateway` 能力下，`models.available.refresh` 的 provisioning 分支重载设置并离线刷新。两种撤销各拦截 3/3，另测 `smol` 自动角色和原生压缩。最终本地拒绝为 403 / `MODEL_ACCESS_REVOKED`，真实 `streamSimple` 观察到重试 0、上游增量 0。 |
| P1-1 无端口 HTTP 与 Responses | 用不同的服务响应区分同端口两侧。 | 工作主机收到 `GET /v1/models`、`POST /v1/responses`、`GET /v1/responses/resp_1`、`POST /v1/responses/compact`。OMP 从 SSE 解析出 `weather` 工具调用，轮询得到 completed，压缩得到加密历史。Chat Completions 也成功。首块到达后取消，上游关闭 1 次。网关阶段执行端命中 0。 |
| P1-2 SSE 和重连 | 原型中静态项与覆盖项为 false，纯动态项为 undefined，当前样本的有效偏好均为 false。 | 静态项、独立模型地址、`modelOverrides`、纯动态发现项均为 false，WebSocket 构造次数 0。同一工作主机重连后逻辑地址、模型对象和 `models.yml` 修改时间不变。 |
| P1-3 聚合背压 | 原型通过共享预算将飞行中原始负载控制在 4 MiB 内。 | [正式压测](../scripts/model-gateway-poc/pressure.mjs) 没有附加发送节流。24 个并发服务流通过 RemotePeer 和 GatewayForwarder 向慢速 HTTP 替身各提交 2 MiB 含 PNG 的 JSON，逐条核对 CRC，共 50,331,648 字节。单流未确认峰值 262,144 字节，待写编码帧峰值 4,161,946 字节，心跳与 broker 各成功 3/3，未触发 32 MiB 断连。 |

## 谁发起了重试

每次只给真实 Responses 适配器一次合成故障。通过 `onProviderRetry`、最终 fetch 和 HTTP 服务三处计数，区分适配器行为与网关行为。

| 首次响应 | OMP 重试次数 | Runtime 发出 | 工作主机收到 | 执行端收到 |
| --- | ---: | ---: | ---: | ---: |
| 401 | 0 | 1 | 1 | 0 |
| 429 | 1 | 2 | 2 | 0 |
| 503 | 1 | 2 | 2 | 0 |
| 307 指向执行端 | 0 | 1 | 1 | 0 |

网关没有额外发送或跟随重定向。早期将撤销表示为 fetch 异常时，上游会按网络错误重试，直到实验的 8 秒取消信号触发。改用本地终止响应后，撤销无需等待重试预算耗尽。

## 实证边界

实验对照会主动关闭保护，向执行端替身发送一次获准直连和三次过期直连，因而日志末尾累计 4 次。诱饵代理的 2 次命中也来自对照组。受管分支单独断言请求增量。子代理场景使用独立 AgentSession，定时任务由真实 PromptScheduler 触发。24 路压测复现并行子代理的传输负载，没有启动 24 个完整的推理任务。没有读取用户密钥或调用付费模型。
