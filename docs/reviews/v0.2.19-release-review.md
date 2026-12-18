# OMP Studio 0.2.19 发布审查

2026-12-18 在 Windows x64 核对 [v0.2.18 以来的变化](https://github.com/the-snowpear/omp-studio/compare/v0.2.18...v0.2.19)。产品代码截至 `7b45bee7`，共 70 个提交。候选版本为稳定版 `v0.2.19`，内置 Runtime `19.5.0-studio.39`。见[双语发布说明和下载](../releases/v0.2.19.md)。

## 重点复核

| 范围 | 验证内容与限制 |
|---|---|
| SSH 和 WSL 本机模型网关 | 分目标授权、请求路由、撤销与断线、旧配置迁移、公网策略独立性。授权目标可以使用本机模型额度，远端同地址模式可能同步密钥。见[隔离实验](../../doc/remote-model-gateway-poc.md)和[验收记录](../../doc/remote-model-gateway-acceptance.md)。 |
| 对话与工具 | 侧栏目录、长输出的按需回读、跨轮后台工具、计划卡和文件变更。执行前的参数预览独立于工具结果。 |
| 设备登录与启动 | 检查设备码登录、禁用后重新启用供应商、Windows 盘符根目录恢复。首启校验仍可能耗时较长。 |
| 打包 | 新增桌面包内 Web Host、远端 Host 和归档 Worker 摘要检查。原生缓存覆盖 Windows 进程与内存模块。保留 macOS 和 Linux 可执行位恢复、架构检查及统一签名发布流程。 |

## 版本与来源

- 脚本同步根包、14 个工作区和 35 处内部依赖，使用 `npm install --package-lock-only` 更新锁文件。对比 844 个条目，第三方依赖未变。根包和 Renderer 的 Mermaid 均为 `^11.16.1`。在独立副本运行 `npm ci`，安装 769 个包。
- 预览开关关闭。用发布准备脚本检查版本唯一性、正式版渠道、四个桌面目标的六个下载文件以及六个 Web / SSH 归档。已检查发行公钥表。
- 上游固定在 `a5f826f1852f60006122faf97da8a784dee50396`，Runtime 从 `studio.23` 升至 `studio.39`。对干净的上游副本应用 477 个 Overlay 文件与四组接缝补丁。重新生成后四份补丁 SHA-256 逐一相同，清单版本与摘要不变。
- `runtime:verify-source`、`protocol:sync:check` 和 `models:catalog:check` 通过。协议镜像覆盖 84 个文件、1,056 项声明，模型目录包含 6,503 条记录。

## 本机验收

- `npm run check -- --production` 用时 335.4 秒，静态规则、类型、核心回归、Renderer 生产包、远端与 Web Host 和沙箱 preload 均通过。
- `npm run omp:verify:patches` 在独立上游副本中完成类型、格式、Python 语法、185 组测试和冒烟检查。1,728 项通过、7 项跳过、0 项失败。验证副本已恢复干净，未改动日常开发用的 vendor。
- `npm run test:tooling` 通过 177 项，在 Windows 上跳过 1 项 Linux AppImage 沙箱用例。另跑 Renderer 的 i18n、ModelGateway、ExecutionTargets、RemoteHostPill、CreateProjectDialog、ModelConfigPage，以及桌面端网关、远端、本地网络和 preload 专项，全部通过。
- Windows x64 复用相同上游与原生源码的本机模块，编译本版 Runtime 二进制并完成冒烟测试与身份探测。能力摘要为 `sha256:2adebf3aed54aeb1a9011ea0e2ed4937d349fe6abea5481ac5603702cb191ee9`。测试用开发签名和发行信任表独立。
- Windows x64 的 NSIS 安装包通过审计，含主程序、Renderer、沙箱 preload、Web 与远端 Host、归档 Worker、原生窗口模块、PTY 服务和签名 Runtime。用 Playwright 在隔离配置中启动打包后的应用，观察到首次初始化完成用时 58.9 秒。此后创建会话用时 12.2 秒，托管 Runtime 握手、终端创建与释放成功。模型调用次数为零。耗时为单次测量，不能代表其他设备。

## 验证边界

网关验证使用本机模拟服务与隔离连接，未连接用户的 SSH 主机、WSL 实例或真实付费模型。未在干净系统上验证 Windows UAC、macOS Gatekeeper、Linux 桌面安装和跨版本自动升级。其他平台以发布矩阵的构建、签名和包审计为准。未将短期启动测试作为长期内存占用或 GPU 闪烁问题的修复证据。

发布前等待 main 的 Windows 与 Linux CI 及缓存预热完成。发布后核对 Latest、下载链接、更新与远端环境清单、Windows 迁移索引以及附件的大小和 SHA-256。
