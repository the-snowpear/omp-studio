# Model Gateway v1 本机隔离实证

验证基线为 Studio `cb210f6a`（含迁移与仓库清理）、OMP `a5f826f1` / `studio.35`、Windows x64、Node 24.13.0、Bun 1.4.4。设计与验收条件见[评审定稿](remote-model-gateway.md)。本页只记录实验，不改变验收条件。

## 复现

在已安装依赖、已铺好 overlay 的 checkout 执行以下命令。可设置 `OMP_POC_VENDOR` 指向另外一个已铺好补丁的 OMP 源码目录。要复现原始反例，请使用上述基线的 vendor。两个脚本不读用户的模型配置，不需要真实 SSH 或账户。

```powershell
node .tools/build-cache/run.cjs npm run check -- --only desktop --suite remote-network.test
node .tools/build-cache/run.cjs node scripts/model-gateway-poc/run.mjs
node .tools/build-cache/run.cjs node scripts/model-gateway-poc/pressure.mjs
```

本机用 127.73.1.1、127.73.1.2 和 127.73.1.3 的 3425 端口分别代表工作主机 A、B 和执行端。网关的 HTTP 解析器不监听端口。隔离的 Bun 子进程加载真实 OMP 模块，使用临时目录、合成密钥和受限 fetch。脚本中的发送前守卫和信贷预算是实验对照，正式实现另有行为测试。测试结束释放服务和临时目录。

| 实验 | 对照与结果 | 实施结论 |
| --- | --- | --- |
| P0-1 | 仅清理继承变量时，agent `.env` 重新注入专用代理，带与不带显式 proxy 的两次请求均在诱饵代理得到 403。真实 ModelRegistry 对本地 SQLite 和 RemoteAuthCredentialStore 的旧凭据均优先于 `auth: none`。改为隔离 broker 并在最终发送点强制代理后，发现、显式 fetch、Bun 子进程和推理未增加诱饵计数，网关未收到旧凭据。 | 保留 A，环境清理、broker 过滤、Runtime 无认证优先和发送前约束须配套生效。 |
| P0-2 | A 先命中 A。切换后旧域名被拒。真实 AgentSession 的后台目录刷新把同一选择的窗口从 16000 改到 32000，并自动采用 B 的地址。对照守卫把任务归属与模型对象分开，旧地址、重绑对象和按相同选择恢复的对象均无法以 A 的身份使用 B，B 的新请求正常。 | 仅依赖合成域名不足。Worker 及恢复会话必须保留原属主，查找和最终发送均受限。 |
| P0-3 | 运行真实 StudioModelRosterService.refreshAll，保留主会话、子 AgentSession 和 PromptScheduler 投递时持有的对象。按顺序，旧网关请求得到 502/502/502，旧直连得到 200/200/200。发送前增加策略检查后两组均拦截 3/3。 | 需要小范围 Runtime 刷新和独立的最后发送检查，不中止整个任务。 |
| P1-1 | 通过 RemotePeer、NetworkStreams 和无监听 HTTP 解析器，B 命中目录、Responses、按 ID 读取和 compact，真实 streamSimple 解析出 weather 工具调用。首块后主动取消，上游关闭计数 1，执行端命中 0。 | 采用原始 HTTP 字节流和双向销毁。 |
| P1-2 | 静态项、覆盖项偏好均为 false，动态项偏好为 undefined，三者实际 WS 偏好均为 false，失败握手 0。同属主重连后模型引用及文件 mtime 不变。 | 受管模型强制 SSE，路由轮换与文件更新分离。 |
| P1-3 | 在已协商分片的 WireFlow 上运行 24 个并发慢消费者，每流 2 MiB 的合成大图负载，共 50,331,648 字节。单流峰值 262,144 字节，聚合峰值 4,194,304 字节，心跳与 broker 各成功 3 次，连接未溢出。 | 复用现有 WireFlow 发送完成回调，保留控制预留和单流 credit，聚合预算按编码后帧计费。 |

**边界**　实验中的 Magpie 是同端口 HTTP 替身。子代理使用独立 AgentSession，定时器由真实 PromptScheduler 触发并通过捕获的模型对象发送请求。该结果不代表跨平台 SSH、WSL NAT / Mirrored、真实 Magpie 计费推理或完整 GUI 长任务已通过实机验收。

