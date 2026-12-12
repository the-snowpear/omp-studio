# 二级页性能改造与验收记录

2026-12-13 · Windows x64 · 起点 `8c5248ea` · OMP 19.4.3

## 里程碑

| 阶段 | 提交 | 范围 |
| --- | --- | --- |
| M1 | `2cd8270` | 按需挂载、图标与计价刷新、YAML 和 SQLite 读取 |
| M2 | `5574a1e` | 导航预热、分包、显示缓存、共享发现与模型快照读取 |
| M3 | `b431536` | Runtime 只读通道、旧端回退、游标复核、连接隔离与设置预取 |
| M4 | 本报告所在提交 | 回归用例、预览启动测试项目、功能索引与终验记录 |

## 实现与约束

- 供应商的模型行在展开后挂载，每帧最多追加 80 行。角色选择器展开后才做完整过滤。站点图标按目录项、偏好和 URL 订阅，异步写入合并为 200 ms 一次。仅有分时计价数据且文档可见时运行计价时钟。
- `secondaryPanels.ts` 统一管理路由分包，焦点或指针按下时启动导入，导航获准后并行读取页面数据。模型、技能、MCP、历史列表和租约显示共用 `ConnectionReads.metadata` 的 128 项 / 16 MiB 预算。显示快照保留 5 分钟，复用已有连接的生命周期、工作区、会话、语言和 authority epoch 隔离。导航已完成的预读允许页面在 2 秒内接收一次。普通重进重新读取，写操作按领域失效。
- 文件版本决定本机 YAML、来源记录和 SQLite 读取缓存是否命中。保存时仍读取磁盘原文校验 `expectedHash`。未连接时先展示未验证配置，连接就绪后重验。只有已连接且结果为 `unverified` 时才分页读取旧模型列表。
- 新 Runtime 宣告 `runtime.views.workbenchRead`。Renderer 用命名查询调用 Host，Host 将请求绑定到当前会话，Runtime 复用原有输入检查和服务。旧端仍走原命令和回执格式。能力涵盖 `runtime.settings.get`、`settings.registry.read`、`accounts.status`、`accounts.status.details`、`session.speed.get`、`session.warming.get`、`models.presets.list` 和 `search.credentials.list`。注册表支持按原生 tab 过滤，设置页全局搜索仍需完整目录，已协商新能力时在进入设置页的同时预取。
- 首次读取可用模型仅检查本地凭据和静态配置，显式刷新仍支持在线发现。普通续页核对内存代次。Host 与第一页并行读取配置，后续分页可兼作代次校验。仅需复核时新端使用带游标的 `limit: 0`，旧端省略 limit。释放租约完成后才返回。

## 生产拆包

按构建文件的原始字节数比较。递归检查静态 import，不把动态导入的 Vite 依赖映射计入静态边。

| 模块 | 改造前 | 改造后 | 减少 |
| --- | ---: | ---: | ---: |
| ModelConfigPage | 408,382 | 205,864 | 49.6% |
| SettingsPage | 364,873 | 230,610 | 36.8% |
| 模型页静态依赖中的 CodeMirror 主模块 | 991,120 | 0 | 100% |

模型页入口原来直接加载 CodeMirror、JSON/YAML 语言、语言目录、会话选项、特性设置和 Runtime 目录演示数据等。现在直接依赖 preload-helper、React、secondaryOwner、Markdown、ErrorBoundary、PageTabBar、model-kinds 和 parse。设置页也已脱离 CodeMirror 静态依赖。工作台的排队 Plan 卡片和反汇编编辑区同步延后加载，避免共享入口提前带入编辑器。

## 测量口径

使用 Windows Electron 生产构建和独立临时配置，每轮启动新进程，向本机配置写入 5 个合成供应商，每个 100 个模型，不使用用户凭据。通过 Chromium 页面内 PerformanceObserver 和 requestAnimationFrame 记录三轮中位数。工作台依次打开模型页、返回工作台、重进模型页，再切到能力中心、设置、首页用量卡、统计页。统计页由首页用量卡进入。计时从导航操作开始，到目标供应商卡片可见的下一次绘制回调。其余页面以主体文本出现为准，统计页不含外部面板完整就绪时间。前后均保留原有导航动画。

| 指标 | 改造前 | 改造后 |
| --- | ---: | ---: |
| 首进模型页，ms | 722 | 337 |
| 重进模型页，ms | 566 | 284 |
| 首进 / 重进的 `models.get` 主进程处理时间，ms | 48 / 39 | 16 / 12 |
| 每次进入的模型配置和子代理定义查询 | 3 | 2 |
| 折叠时的模型行 | 500 | 0 |
| 首进 / 重进的长任务数 | 3 / 3 | 2 / 2 |
| 首进 / 重进最长任务，ms | 277 / 286 | 128 / 74 |
| 切入能力中心，ms | 251 | 262 |
| 切入设置，ms | 250 | 261 |
| 首页切入统计，ms | 142 | 151 |

首进的三次原始数据为 799、722、663 ms，改造后为 337、318、396 ms。重进分别为 473、566、898 ms 和 284、272、309 ms。最终六次进入的首次 DOM 提交均出现 5 个供应商卡片，没有读取占位。回归测试还通过延迟第二次 `models.get` 响应确认，重进时可以同步显示缓存，响应到达后改用新数据。同步读取与点击后绘制耗时是不同的指标。

IPC 统计来自 Electron 主进程处理函数，剔除了工作台初始化时的目录读取。每次进入各有一次 `models.get`，子代理定义从两次变为一次。处理时间未包含 IPC 传输和 React 提交。长任务统计窗口从点击开始，覆盖到首帧后 5 秒，阈值为 50 ms。采样使用页面计时和 DOM 观察，没有保存 DevTools 完整 trace。

其余三页的导航中位数分别增加 11、11、9 ms。样本量小，部分时段与自动化检查并行，无法据此判断变化原因。能力中心首进技能页的 `mcp.get` 已从一次降为零。设置分组和编辑器首次使用需要加载独立模块。

## 验收范围

- 真实 Host 路径使用临时目录，未安装受管 Runtime，也未向模型发送请求。首次只挂载供应商页签，展开 100 行并收起后回到 0 行。未连接时账户显示不可用。统计面板只验收到页面壳，未测真实统计服务启动耗时。
- 同一构建以 `?preview=1&marks=off` 打开，六个模型页签和九个设置分组均有内容，编辑供应商后出现 CodeMirror。发布开关保持关闭，测试通过 `switchEnabled` 覆盖切换路径。
- 已挂载视图的 `zh → en → zh` 覆盖供应商展开与编辑、能力中心数据来源和 MCP 开关、设置项与 JSON 草稿。预览与真实路径均有组件测试。Runtime 语言消息和只读视图使用本机 Bridge 测试，兼容分支使用缺少新能力的客户端和模拟回执。未做真实 SSH、macOS、Linux 或已安装旧版 Runtime 的设备验收。
- 检查通过构建缓存包装器执行。Time Travel 测试临时目录需置于 Git 仓库外，以免继承父仓库的忽略规则。Renderer 依赖 overlay 中的 HTML 表单模型，在干净子模块上重建前先运行 `npm run omp:overlay:apply`。重放验证后子模块恢复干净。

## 验证命令

定向套件通过项目唯一检查入口执行。下列命令使用 checkout 本地的缓存包装器。在本次 Windows 验收中，完整生产检查的 `OMP_STUDIO_BUILD_CACHE_ROOT` 设为 D 盘仓库外目录。Runtime 重放时由脚本临时应用 overlay 和接缝补丁。完整构建使用已应用补丁的源码。

```powershell
node .tools/build-cache/run.cjs npm run check -- --fast
node .tools/build-cache/run.cjs node scripts/check.mjs --only host-client-api --suite omp-models-adapter --suite models-yml-roundtrip --suite model-adaptation --suite runtime-model-snapshot --suite omp-mcp-adapter --suite omp-discovery --suite omp-agent-definitions-adapter --suite omp-usage-adapter --suite shared-reads --suite facade-history
node .tools/build-cache/run.cjs node scripts/check.mjs --only desktop --suite session-commands --suite runtime-session
node .tools/build-cache/run.cjs node scripts/check.mjs --only renderer --suite ModelConfigPage --suite SubagentsPanel --suite WebSearchPanel --suite ComposerModelPicker --suite ModelCompactionPane --suite ModelSystemTemplates --suite AccountStatusPane --suite SessionOptionsPane --suite providerIcon --suite CapabilitiesPage --suite shellModelLoader --suite SettingsPage --suite SettingsRegistry --suite HistoryPage --suite StatisticsPage --suite DeferredPanel --suite NavRail --suite projectReads --suite i18n
node .tools/build-cache/run.cjs npm run check -- --only renderer
node .tools/build-cache/run.cjs npm run check -- --only production
node .tools/build-cache/run.cjs npm run omp:verify:patches
node .tools/build-cache/run.cjs npm run test:tooling
node .tools/build-cache/run.cjs npm run check -- --production
```

静态规则和编译、Host / Desktop / Renderer 定向套件、Renderer 核心套件、独立生产包构建及完整生产检查均通过。Runtime 的 `studio.10` 重放覆盖 180 个测试文件，汇总 1,552 项通过、8 项跳过，烟雾测试通过。第一次重放在归档测试清理 SQLite 临时文件时遇到 Windows EBUSY，使用仓库外的独立临时目录从头重跑通过，子模块已恢复干净。重放使用了同一上游版本在本机已有的 Windows 原生模块。

工具链测试使用的两个临时项目补齐了启动器所需的文件。原有依赖修复、生产预览缓存复用和失效断言均保留。工具链 170 项通过，1 项 AppImage 测试按平台跳过。完整生产检查覆盖核心套件、preload、远端 Host、Web Host 和 Renderer 生产包。

隔离 Electron 采样实例在关闭时出现过窗口销毁和连接关闭告警，采样已在退出前保存。另有首页读取和更新检查超时，未把外部更新可用性计为通过。用例没有覆盖完整退出流程、真实登录或付费请求。未单独录制图标返回时的 React Profiler 根提交次数。
