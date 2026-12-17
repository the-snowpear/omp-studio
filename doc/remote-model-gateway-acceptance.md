# Model Gateway v1 验收记录

2026-12-18，Windows x64 本机。验收基线为[评审定稿](remote-model-gateway.md)第 10 节。以下记录区分了真实 OMP 模块、独立的本地模拟服务与需要实机的环境。

**结论**　采用方案 A，保留 Remote 控制附着和独立网络通道。工作主机用进程内 HTTP 解析器转发，执行端使用 `modelGateway.v1` 和作用域域名。P0-2、P0-3 证明单纯移除路由及刷新目录不足。Runtime `studio.39` 增加属主隔离、离线重载、发送前撤销和无重试拒绝。上游仍固定在 `a5f826f1852f60006122faf97da8a784dee50396`。原型、正式链路数据及故障重试次数见[六项隔离实验](remote-model-gateway-poc.md)。

## A1–A11 本机证据

桌面测试位于 [apps/desktop/test](../apps/desktop/test/)，界面测试位于 [apps/renderer/src](../apps/renderer/src/)。专用会话测试使用 Windows 命名管道、认证后的真实 RemotePeer、两路传输、真实配置文件和临时凭据服务。部署、主机探测和业务 Host 由测试替身提供，未联系用户的 SSH 主机。

| 项目 | 实测结果 | 证据入口 |
| --- | --- | --- |
| A1 首连 | SSH 和 WSL 路径先绑定通道、配置网络并下发默认停用快照，确认或跳过后再 bootstrap。跳过保留待确认项，公网配置可用。无界面重连没有弹窗。 | `remote-manager.test.ts`、`gateway-attachment.test.ts` |
| A2 选路 | 三种公网策略 × 三种模型决定共 9 组。使用两个 3425 端口的回环别名模拟两个地址空间。网关只命中工作主机，停用两端增量均为 0，同地址只命中执行端。原有公网回退和私网限制独立验证。 | `model-gateway.test.ts`、`remote-network.test.ts`、`local-network.test.ts`、`ModelGateway.test.tsx` |
| A3 目的地与认证 | 覆盖 localhost、127/8、IPv6 回环、双栈通配地址、混合目的地、带密 URL、前缀、可信及不可信 TLS、主机名不匹配。同一服务按供应商、模型和覆盖项分别注入认证头。真实环境变量与命令在工作主机解析。 | `gateway-policy.test.ts`、`model-gateway.test.ts` |
| A4 流式调用 | Responses 目录、SSE 工具调用、按 ID 轮询及默认压缩均通过。真实适配器没有发起 WS 握手。首块先到，取消关闭上游。24 路慢消费并发合计 48 MiB，心跳与 broker 可响应。 | [POC](remote-model-gateway-poc.md)、`remote-network.test.ts` |
| A5 错误 | 401、429、503、307 的每次 Runtime 发送和服务接收一一对应。gzip 字节及编码保持一致。分别覆盖上游不可达、上传未完、TLS 建连超时、等待首包、流空闲、取消与断流。 | `model-gateway.test.ts`、[Runtime 探针](../scripts/model-gateway-poc/runtime.mjs) |
| A6 作用域 | 两个 SSH 目标和 WSL 并行生成不同视图。两台模拟工作主机接管同一安装时更换域名，历史 Worker 保留属主。后台刷新、窗口变化和从实际会话文件恢复均未让 A 的任务访问 B。 | `gateway-policy.test.ts`、`gateway-attachment.test.ts`、P0-2 |
| A7 运行中撤销 | 过期 routeId、revision、迟到授权窗口均无法恢复访问。关停中止在途网关流。旧直连与网关对象在主会话、子代理、定时触发及自动角色中都停止派发。撤销直连时模拟 broker 503，旧密钥被移除，未关联的公网配置保留并上报同步异常。 | `remote-manager.test.ts`、`remote-provisioning.test.ts`、`gateway-attachment.test.ts`、P0-3 |
| A8 重连 | 仅路由或本机密钥变化时不写两个配置文件。令牌或 broker 地址变化只更新 broker，旧令牌返回 401。模型摘要变化才重写模型并刷新。验证服务重开后安装标识不变、同工作主机重连模型引用和修改时间保持不变。 | `remote-provisioning.test.ts`、`gateway-attachment.test.ts`、`remote-recovery.test.ts`、P1-2 |
| A9 升级 | 旧含密快照在 bootstrap 前覆盖，未获授权的回环候选停用并提示清理。缺能力时阻止含回环配置下发，纯公网配置继续兼容。模拟原子写入失败，路由保持关闭，运行态读取到更新保护。 | `remote-manager.test.ts`、`remote-provisioning.test.ts`、`gateway-attachment.test.ts` |
| A10 信任边界 | 代理分权、显式 fetch、agent 环境、无认证优先、未知服务、路径与方法限制、请求头剥离、按目标的凭据列表和刷新归属均通过。移除供应商后重载不会经原生凭据回填。错误信息不回显 YAML、命令或 broker 错误片段。预览不触发真实授权。 | `gateway-policy.test.ts`、`remote-provisioning.test.ts`、`remote-network.test.ts`、`studio-model-gateway.test.ts`、P0-1 |
| A11 界面 | 同一挂载页在真实数据分支（模拟 IPC）和预览分支分别完成 zh → en → zh，选择和草稿保留。检查 marks 关闭、WSL 镜像网络提示、过期响应隔离、故障复查和公网出口独立显示。仅权威刷新成功时提示目录可访问。 | `workspaces/ModelGateway.test.tsx`、`i18n/i18n.test.ts`、工作位置和模型页测试 |

## 可复现命令与结果

在新工作树运行。Windows 本机使用已有的构建缓存入口。缓存的临时目录位于另一个 Git 工作树内，设置 Git 向上查找的边界，避免临时仓库测试发现外层项目。未改变 Git 全局配置或测试断言。

```powershell
$env:GIT_CEILING_DIRECTORIES = node .tools/build-cache/run.cjs node -p "require('node:os').tmpdir()"
$env:BUN_EXE = (Get-Command bun.exe).Source
node .tools/build-cache/run.cjs npm ci --prefer-offline --no-audit --no-fund --ignore-scripts
node .tools/build-cache/run.cjs npm run omp:overlay:apply
node .tools/build-cache/run.cjs npm run omp:install-deps
```

在 vendor 中修改 Runtime 前，先把新增上游路径登记到 `scripts/omp-seam.mjs`。原生模块使用相同上游版本在本机已有的 Windows x64 产物。回收和验证使用不同的上游工作目录。只有维护补丁时才需要执行 regen。

```powershell
node .tools/build-cache/run.cjs npm run omp:patches:regen
node .tools/build-cache/run.cjs npm run protocol:sync:check
node .tools/build-cache/run.cjs npm run omp:verify:patches -- --source tmp/verify-omp
node .tools/build-cache/run.cjs npm run test:tooling
```

- 协议镜像一致，共 84 个文件、1,056 个声明。Runtime 版本和补丁清单均为 `studio.39`。
- 干净的 `tmp/verify-omp` 副本与子模块同一提交，已准备依赖和原生模块。验证包含 overlay、4 组补丁、上游源码检查及冒烟测试。185 组 Bun 汇总为 1,728 项通过、7 项跳过、0 项失败。网关专项 3 项全部通过，验证目录退出后干净。日常 vendor 保持仓库约定的已应用状态。
- 工具门禁 173 项通过、1 项跳过、0 项失败。跳过项是 Linux AppImage 在 unshare 失败时的参数及沙箱检查。

```powershell
node .tools/build-cache/run.cjs node scripts/model-gateway-poc/run.mjs
node .tools/build-cache/run.cjs node scripts/model-gateway-poc/pressure.mjs
node .tools/build-cache/run.cjs npm run check -- --only desktop --suite gateway- --suite model-gateway --suite remote- --suite local-network.test --suite preload.test
node .tools/build-cache/run.cjs npm run check -- --only renderer --suite ModelGateway.test --suite ExecutionTargets.test --suite RemoteHostPill.test --suite i18n.test --suite CreateProjectDialog.test --suite ModelConfigPage.test
node .tools/build-cache/run.cjs node --test --test-concurrency=3 apps/desktop/dist/test/gateway-*.test.js apps/desktop/dist/test/model-gateway.test.js apps/desktop/dist/test/remote-*.test.js apps/desktop/dist/test/local-network.test.js apps/desktop/dist/test/preload.test.js
node .tools/build-cache/run.cjs npm run test:built -w @omp-studio/renderer -- --maxWorkers=3 ModelGateway.test ExecutionTargets.test RemoteHostPill.test i18n.test CreateProjectDialog.test ModelConfigPage.test
node .tools/build-cache/run.cjs npm run check -- --production
git diff --check c716035c
```

- 六项实验通过。桌面专项 17 个文件、149 项通过。渲染专项 6 个文件、81 项通过。两个专项均无跳过。直接调用测试框架用于核对数量，未将重复运行计入总数。
- 生产门禁通过，包括协议镜像、架构、选择器、动效、类型、核心套件、远端 Host、Web Host、沙箱 preload 和 Renderer 生产包。
- 早期检查曾遇到临时目录的外层 Git 发现问题和渲染懒加载超时。隔离临时目录并纳入完整迁移基线后，独立重跑有关的四个界面文件 120 项通过，随后完整生产门禁通过。
- 用 Playwright 在浏览器中检查了挂载的实际组件及模拟数据，包括浅色中文、深色英文、关闭演示标记、窄屏下拉和 WSL 风险提示。未向真实账户写入决定。

## 尚需实机验收

| 环境 | 核对重点 |
| --- | --- |
| Linux 和 Windows SSH 执行端，Windows、macOS Apple Silicon、Linux x64 工作主机 | 安装带 `studio.39` 或更新兼容版本的签名 Runtime，核对首次部署、重连、工作主机退出、真实服务重启、跨工作主机接管和长任务。 |
| Windows 11 WSL2 NAT 和 Mirrored | 在普通发行版中测试首次打开、停止和重启、同端口归属及 IPv4 共享语义。应分别记录 IPv4 与 IPv6 结果。本机仅发现 Docker 内部发行版，没有使用它做产品验收。 |
| 真实 Magpie 与桌面安装包 | 由获授权的测试账号验证实际目录、推理、长思考、工具、断流恢复、压缩、费用及取消。还需检查完整 Electron 交互、真实并行子代理与定时任务。 |

本次未发布签名二进制或访问付费服务。停用只能阻止后续使用。旧版本在其他位置留下的密钥副本仍需检查和轮换。

## 变更文件

相对已包含架构迁移的 `c716035c`，共 64 个文件，新增 21 个、修改 43 个。A 表示新增，M 表示修改。补丁的生成内容包含 OMP 供应商登记、配置 schema、代理、传输和压缩入口。未修改上游固定版本或评审定稿。

```text
M  apps/desktop/src/main.ts
M  apps/desktop/src/preload.ts
M  apps/desktop/src/remote/connected-services.ts
A  apps/desktop/src/remote/credential-relay.ts
A  apps/desktop/src/remote/gateway-attachment.ts
A  apps/desktop/src/remote/gateway-catalog.ts
A  apps/desktop/src/remote/gateway-decisions.ts
A  apps/desktop/src/remote/gateway-forwarder.ts
A  apps/desktop/src/remote/gateway-projection.ts
M  apps/desktop/src/remote/host.ts
M  apps/desktop/src/remote/ipc.ts
M  apps/desktop/src/remote/local-network.ts
M  apps/desktop/src/remote/local-vault.ts
M  apps/desktop/src/remote/manager.ts
A  apps/desktop/src/remote/model-access.ts
M  apps/desktop/src/remote/network-proxy.ts
M  apps/desktop/src/remote/network-stream.ts
M  apps/desktop/src/remote/provisioning.ts
M  apps/desktop/src/remote/server.ts
M  apps/desktop/src/remote/shared.ts
M  apps/desktop/src/remote/wire.ts
M  apps/desktop/src/runtime-session-types.ts
M  apps/desktop/src/single-runtime-worker.ts
A  apps/desktop/test/gateway-attachment.test.ts
A  apps/desktop/test/gateway-policy.test.ts
M  apps/desktop/test/local-network.test.ts
A  apps/desktop/test/model-gateway.test.ts
M  apps/desktop/test/remote-manager.test.ts
M  apps/desktop/test/remote-network.test.ts
M  apps/desktop/test/remote-provisioning.test.ts
M  apps/renderer/src/i18n/locales/en.ts
M  apps/renderer/src/i18n/locales/zh.ts
M  apps/renderer/src/ModelConfigPage.tsx
A  apps/renderer/src/preview/modelGatewayPreview.ts
M  apps/renderer/src/workspaces/ExecutionTargetPicker.tsx
M  apps/renderer/src/workspaces/ExecutionTargets.tsx
A  apps/renderer/src/workspaces/modelGateway.css
A  apps/renderer/src/workspaces/ModelGateway.test.tsx
A  apps/renderer/src/workspaces/ModelGateway.tsx
A  apps/renderer/src/workspaces/ModelGatewayDialog.tsx
M  apps/renderer/src/workspaces/RemoteHostPill.tsx
M  apps/renderer/src/workspaces/SshConnectionForm.tsx
M  apps/renderer/src/workspaces/SshPreparationDialog.tsx
M  doc/feature-index.md
A  doc/remote-model-gateway-acceptance.md
A  doc/remote-model-gateway-poc.md
M  docs/ssh-workspaces.md
M  docs/wsl-workspaces.md
M  omp-patch/overlay/packages/coding-agent/src/studio/bridge-capabilities.ts
M  omp-patch/overlay/packages/coding-agent/src/studio/bridge-server.ts
M  omp-patch/overlay/packages/coding-agent/src/studio/generated/contracts/model-services.ts
M  omp-patch/overlay/packages/coding-agent/src/studio/model-services-protocol.ts
M  omp-patch/overlay/packages/coding-agent/src/studio/services/model-roster-service.ts
M  omp-patch/overlay/packages/coding-agent/src/studio/services/workbench-service.ts
A  omp-patch/overlay/packages/coding-agent/test/studio-model-gateway.test.ts
M  omp-patch/patches/0001-studio-cli-entry.patch
M  omp-patch/patches/0002-studio-session-runtime.patch
M  omp-patch/patches/series.json
M  packages/host-client-api/src/omp-models-adapter.ts
M  packages/studio-protocol/src/contracts/model-services.ts
A  scripts/model-gateway-poc/pressure.mjs
A  scripts/model-gateway-poc/run.mjs
A  scripts/model-gateway-poc/runtime.mjs
M  scripts/omp-seam.mjs
```
