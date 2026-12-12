# OMP 19.5.0 迁移与本地验收

2026-12-12 在 Windows x64 集成。Studio 保持 `0.2.16`，发布预览开关保持关闭。上游固定为正式标签 `v19.5.0`，提交 `a5f826f1852f60006122faf97da8a784dee50396`。本地验证的 Runtime 为 **`19.5.0-studio.6`**，补丁集摘要为 `sha256:2634d4bf078871a3ef9cf6167c36b9a7a898acc44fec8f4b0eeec5e412cbd121`。

## 合入与契约

本地集成提交为 `add52330`（Runtime 与注册表）和 `65793757`（Renderer 与浏览器夹具）。入口按功能登记在[功能索引](../../doc/feature-index.md)。

在 `feat/omp-19.5.0-backend` 上执行 fetch 和 merge 时，远端前端分支仍指向 `ef6a3c85`，Git 报告已是最新。交付 ZIP 内的 Git bundle 通过校验，要求的基线正是该提交。将 bundle 的 `feat/omp-19.5.0-frontend` 快进合入到 `5d1733c2`，没有冲突。保留了原始提交和[前端交付清单](../../doc/omp-19.5.0-frontend-delivery.md)。没有推送分支、发版、覆盖本机安装或修改受信任密钥表。

[Phase 1 台账](../../doc/omp-19.5.0-contract-ledger.md)记录的 `studio.5` 是集成前基线。首次对照发现原生 697 个设置经 Studio 过滤后暴露 561 项。补入 `autolearn.maxTurns` 和只读的 `enabledExtensions`，后者通过分层服务写入，补丁工具自动递增版本。用隔离设置实例调用 `StudioSettingsRegistryService.read()`，剔除用户值、来源和运行时状态后按原生顺序生成 563 项预览元数据，修正 26 项差异。应用了 18 个新增键、7 个删除键及 `sloppy`、`branches`、空闲压缩和缓存续期默认值。真实进程再次逐项对比了 ID 和顺序。

## 九项场景与覆盖范围

| [PRD §7.4](../../doc/omp-19.5.0-adaptation-prd.md) | 集成结果和证据 |
| --- | --- |
| 能力与提及 | 新旧命名空间均经 Bridge 返回 2 个候选，包含浏览器激活元数据。顶栏读会话快照，旧端查询回到 `mcp:`。运行时操作遵循已协商能力，缺少能力时隐藏入口或显示升级提示。 |
| 草稿与 Slash | 行首命令、独立命令菜单和参数分发保留原草稿。回归覆盖 `/debug request`、`/perf 14`、`/cd`、`/handoff --local`、`/secrets rm #7`。目录选择从 Renderer 经 Chrome API、preload 和 IPC 进入 Main，Web 可手填路径。 |
| Tangent | 初次挂载或重连读取 `tan.list`，在线事件优先，Dock 按所属会话取同一实体。真实进程启动、停泊、追问、事件和回读均通过。针对性追问只有一次本地模型请求，主代理 0 次。 |
| 回退与历史 | 原回退框可进入分支图。整轮只接受活动路径上的用户请求，按块回退保留所选块，工具回退同时保留结果。共用文件恢复、重载、草稿和撤销流程。Canary 预览思考、回复及工具，执行工具回退后建立并比较两条路径。侧栏和历史按会话及叶子定位，分叉草稿在打开前保护图片。 |
| 作业与 Work Tape | Bash 后台作业提供最新行，`proc://` 通过内部资源查看器读取。Canary 读出真实输出并调用跟随和固定主输出的 `jobs.inspect`。重定向流、取消、扩展来源和托盘只计代理由源码审查与行为测试覆盖。 |
| Ask 与秘密 | 流式问题和图片经过 Store 及工具卡显示，正式答复使用现有图片、选项、备注和跳过流程。取消秘密保护和按编号删除受能力约束。对分叉后的 SVG 草稿、临时秘密及语言切换做了回归。 |
| 请求与性能 | 受控 SSE 延迟在 20,159 ms 触发首帧等待。实时读取按代理和游标隔离，轮询串行。Canary 读取请求、8 条原始流记录和 16 条日志。向隔离目录写入一个受控采样窗口，经原生 WAL 和 SQLite 读取，确认 CPU 热点、卡顿、导出哈希和隐私字段剔除。 |
| 模型、账号、导入 | 正价与智能分绘制对数前沿，按模型合并路由，已分配角色单独着色。选择器提供轻量入口。Google AI Ultra 读取供应商状态、设备绑定和额度提示。使用隔离 AGY 轨迹实测列表、预览、指定目录导入，导入期间没有模型请求。 |
| 扩展与设置 | 真实临时 Skill 全局禁用、项目启用，全局编辑层返回 `enabled-by-project` 锁定原因。设置快照、来源、作用域和编辑状态按真实注册表核对，Exa 使用 `lite/full`，未完成作业策略使用 `handoff/block`。 |

`vendor-auto-graph.ts` 的五个原生导出与新版本兼容。沿用 Vite 别名，声明中补出规划器的 `kind`。日历、桑基图、矩形树图、权衡散点与含 `24/24` 的记分卡均经真实推断、生成 SVG 和安全检查。浏览器端 testkit 入口只加载夹具，Node 套件仍从 Node 入口导出。

## 源码与生产门禁

后端 worktree 复用了主 checkout 的 `.tools/build-cache/run.cjs`，依赖和临时文件在 D 盘。Node 24.13.0、Bun 1.4.4。下表各命令最终均以 0 退出。

| 命令 | 实测 |
| --- | --- |
| `npm run protocol:sync:check` | 86 个镜像文件、961 条声明一致。 |
| `npm run models:catalog:check` | 6,503 条，目录版本 `75f214e463cfe0d8`。 |
| `npm run check -- --production` | 最终复检 430.3 秒。架构、选择器、动效、类型、核心套件、Renderer、远端 Host、Web Host、沙箱 preload 通过。 |
| `npm run test:tooling` | 171 通过，1 项 Linux 专属测试跳过。 |
| `npm run omp:patches:regen` | 4 组接缝由工具生成。再次生成保持 `studio.6` 和摘要不变。 |
| `npm run omp:verify:patches` | 首次 Worker PTY 的 Bash 在 10 秒内无输出。用独立 Windows 登录会话从干净 pin 原样重跑，保留原超时和断言。耗时 25 分 35 秒，484 个 overlay 文件、4 组接缝、185 个测试文件，1,624 通过、8 跳过、0 失败。上游 lint 24 个警告、0 错误，CLI 冒烟通过，结束后 vendor 干净。 |

另跑了草稿、分叉、设置等 6 文件 158 项，以及命令、图表、Markdown、侧栏等 22 文件 177 项。回退用语与天数文案修正后，又跑了包含 i18n、回退和图表的 9 文件 110 项及 Renderer TypeScript 构建，均通过。各次切片存在重叠，不能相加。使用项目生产门禁和受影响行为测试，没有执行全部 workspace 的 `--all`。

## Windows x64 Canary

在应用 overlay 的隔离工作树中构建原生 addon 和 `omp.exe`。用一次性 Ed25519 密钥签署 canary 清单和校验表，对原始字节验签，复算 SHA-256，核对 PE 机器类型。签名校验表覆盖 `omp.exe` 和清单，单列的 addon 哈希独立计算。已移除临时私钥。

| 文件 | 字节 | SHA-256 |
| --- | ---: | --- |
| `omp.exe` | 344756736 | `e3d0dac658030bc41e04f1131b47cd86c198fb5e6bfccbe55f3531df95ec1b22` |
| `pi_natives.win32-x64.node` | 159869952 | `283c3dc3e7c9b15cb7a072a4e87f100d243b879af0de06fda5fa42ed7e534913` |

构建产物与 D 盘临时副本的 `--version`、`--smoke-test` 和 `probeRuntimeIdentity` 通过。握手协议 1，profile 为 `limited`，能力哈希为 `sha256:aebc75e1c5f49f9b17ef4fc59cbfa47aedc5b31efeb5db39f1e197637ccf5b2f`，内置命令清单哈希为 `sha256:2b5b2c79f97551bdf00d2d0f7d8119f0c195d46eddb095c425a78075a10ea37b`。

专项探针使用真实 `omp.exe --mode studio-host`、受限命名管道、临时工作区和本地模型服务器。退出请求指定 `drain: true`。管道在终态回执抵达前关闭，符合 `runtime-resolver.ts` 已记录的退出竞态。按生产探针判据核实主进程自行退出，退出码 0，未强杀。子进程及端口另行复查。重放期间有一次临时 daemon 数据库清理的 EBUSY 警告，随后复查该目录已消失。

## Chromium GUI

使用 Playwright 和 Chromium 158.0.8127.18，入口为 `runtime-migration-harness.html?surface=195`。受控模式调用类型化 fixture 客户端，两个预览模式读取演示数据。浏览器矩阵和真实进程探针独立执行。

| 场景 | 同挂载中英中切换 | 英文 760 × 900 |
| --- | --- | --- |
| 受控真实路径 | 保留文本、图片字节和秘密芯片身份、追问草稿、搜索词、诊断页签、时间范围、移动与交接表单。切换到旧端模拟验证升级提示。 | 页面、分支对比与抽屉、对话框宽度 760，主要操作均在视口内。 |
| `preview=1` | 同上，另查历史折叠、思考与工具选点、摘要草稿、导出与追问，演示标记可见。 | 页面和对话框宽度 760，主要操作无横向裁切。 |
| `preview=1&marks=off` | 同上，检查切换、导出及追问后无演示标记或提示。 | 页面和对话框宽度 760，主要操作无横向裁切。 |

最终轮保留 32 张本地截图，检查 1280 × 900 中英文和 760 × 900 英文。受控目录选择返回路径，预览不调用系统选择器。Playwright 记录 0 个 `console.error`、0 个 `pageerror`。关闭浏览器、Vite 和本地模型服务后，复查本次进程与监听端口为空。Canary 完成后核对全部 484 个 overlay 文件、逆向卸载四组补丁并复查 vendor，工作树与索引均干净。

## Phase 2.5 前端与桌面收尾

2026-12-12 在 `feat/omp-19.5.0-backend` 上从 `c8f9e3c0` 继续。Studio `0.2.16`、Runtime `19.5.0-studio.6` 和 `PREVIEW_MODE_SWITCH_ENABLED = false` 均保持原值。

| 本地提交 | 改动与验证 |
| --- | --- |
| `5c520a2f` 分支对比 | 预览按分叉点、打开时间和当前语言生成比较内容。中英中切换保留同一个分支栏，标题、首条提示和逐条摘要随语言更新。真实结果保留原文，切换分叉点后丢弃旧查询的迟到结果。 |
| `0ad151ae` 运行中角标 | 顶栏和任务栏仅计 `runningCount`。只运行 Shell 作业时不显示运行角标或进度条。展开活动中心仍能查看服务和计时，跳转测试覆盖本地与远程目标。 |
| `ee9051d1` 模型配置 | 原生登录和供应商卡片区分即将停服与已停服，按 UTC 日历日期显示服务截止日。全局图片上限接受正整数或 `off`，清空提交 `null`，真实保存使用 `models.yml.write` 和当前文件哈希。自定义模型与目录覆盖都支持 `compat.extraBody`，非法 JSON 和非对象阻止保存，清空已有值用空对象删除覆盖。预览修改只保存在本地。 |
| `b069167b` JSON | 10 项起按行显示标量，布尔条汇总少数值的数量和原始索引。超过 50 项按区间延迟展开，更大的输入分层折叠。回归覆盖 10 万项数组和嵌套对象。 |
| `c76cd96c` Bash 标题 | 两个标题入口都使用 `projectWorkTape`。多程序显示名称链，合并连续重复的程序，超过五组显示省略数量。单程序、缺少轨迹时显示原始命令。 |
| `71eda3c8` Ask | 视频拖放通过桌面 `getPathForFile` 插入路径，浏览器仅可用相对路径或文件名。长问题超过六行可用按钮或 `Ctrl+O` 展开和收起。非输入态 `↑` 或 `k` 聚焦备注，`s` 跳过，`↓` 回看，悬停可读问题摘要并直接跳转。普通队列换题保留草稿，原生布尔卡片记录跳过并保留备注，回看不会提交。 |

### 本次验证条件

干净的上游子模块缺少 Studio 提供的 `html-form/model.ts` 和 `svg-source.ts`。在 D 盘独立目录从锁定提交导出上游，按 `series.json` 的顺序应用既有四组补丁，再复制 overlay。将隔离的验证目录指向这份源码，复用当前 checkout 的依赖和桌面子包依赖。逐字节比对了 41 个 Renderer 文件和 2 个桌面文件。原工作树没有应用或重新生成补丁，没有更新子模块。

构建和测试通过主 checkout 的 `node .tools/build-cache/run.cjs` 执行。默认缓存位置位于主仓库忽略的 `tmp/` 下，时间回溯测试的临时目录会被 Git 当成主仓库的一部分。将 `OMP_STUDIO_BUILD_CACHE_ROOT` 改到仓库外的 D 盘临时目录后，桌面与 Host 时间回溯、任务栏合计 23 项通过。没有变更这些测试的超时或快照判据。

- Renderer 专项 `npm run test -w @omp-studio/renderer -- …` 共 51 个文件、449 项通过，含 `i18n.test.ts` 8 项、活动中心 10 项、模型配置与参数弹窗 41 项。工具标题测试原来重复读取可见路径和隐藏测宽节点，在基线复现后将断言定位到可见路径。jsdom 对 Canvas 和 CodeMirror 布局有环境警告。
- `node --test apps/desktop/dist/test/taskbar-notifications.test.js` 共 12 项通过，包含仅后台作业和混合任务两种状态。
- `npm run check -- --production` 退出码 0，耗时 426.3 秒。协议镜像、架构、选择器、动效、类型、核心包、Renderer 套件和四项生产构建全部通过。扩展回归与门禁并发时，工作区拖拽测试曾超过 15 秒，随后两次生产门禁的 Renderer 核心套件均通过该用例。该文件由核心套件覆盖，未计入上面的 51 个专项文件。

### 浏览器复验

在 Chromium 158.0.8127.18 重跑 `?surface=195`，保留 32 张本地截图。受控真实路径、有标记预览和 `marks=off` 预览均在同一挂载实例执行 `zh → en → zh`。草稿、图片、秘密芯片、搜索与页签状态保持不变。窄窗 760 × 900 共检查 24 个状态，文档宽度均为 760，未发现主要控件横向裁切。无标记模式的 9 个状态均无演示提示。

人工复核 `preview-branches.png`，两张卡片的标题、提示和正文均为英文。脚本同时核对比较区无汉字、切回中文后原文恢复。左上角的“中文”是验收页切换目标语言的按钮。另在独立的窄窗页面加载实际组件，核对视频文件名、长问题、布尔卡片备注和回看、数组分组、停服日期、图片上限和附加请求字段。两轮均为 0 个 `console.error`、0 个 `pageerror`。关闭浏览器和 Vite 后，端口 49257、49289 均无监听。

本轮模型保存验证到类型化客户端的命令参数与回执，未改写个人 `models.yml`。桌面文件路径通过受控 Chrome API 验证，系统任务栏通过控制器测试验证。沿用 Phase 2 的 Canary 记录，本轮未重建 Runtime。

## 适用范围

本次覆盖 Windows x64 本机源码、开发密钥签名产物、真实 Bridge 和 Chromium 受控页面。未在 macOS、Linux、真实 SSH 旧 Runtime、真实 Google/Antigravity OAuth 与在线配额、计费或外部图像服务上实测。目录选择器用受控 Chrome API 验证返回路径，未操作系统原生对话框。未将独立 Electron 浮窗、系统托盘、实际安装升级和每一条真实供应商路径计入 GUI 通过项。未发布安装程序或使用正式签名凭据。
