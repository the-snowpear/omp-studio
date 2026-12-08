# OMP 19.4.3 迁移报告

目标上游固定为正式标签 `v19.4.3`，提交 `95ebe3e61da61c2d6e1bfaee8e95f604db5312f0`。M7 验收基线为 `19.4.3-studio.25`，`patchsetDigest` 为 `sha256:a1483f33407321efebae8d13a4d2fc203efd1e3fbf2014f4edef34b1dd308866`；后续整改的版本与验证单列于下节，当前源码身份以 `omp-patch/patches/series.json` 为准。工具链使用 Bun `1.4.4`、Rust `nightly-2026-11-08`；Studio workspace 仍为 `0.2.14`。本轮在本地分支 `codex/omp-1943-integration` 完成，不发布安装包、不创建 Tag、不推送远端，也不安装到用户配置目录。

里程碑提交链：`c6e2e027`（M1）→ `23203e54`（M2）→ `5de7aa91`（M3）→ `ada0df21`（M4）→ `783df8f7`（M5）→ `52e60677`（M6）→ 本报告所在的 M7 提交。M7 同时收录最终 Windows daemon 启动修复、跨阶段 GUI 验收入口及迁移归档；最终完整提交身份可由 `git log --format='%H %s' 52e60677..HEAD` 查询，不在提交自身嵌入不可自洽的哈希。

## 迁移后整改（2026-12-06 至 2026-12-07）

Batch 1 已提交为 `04134586`，修复秘密粘贴与私有通道、工具规则草稿、资源错误、进程诊断、下载命名、GitLab、slash 数值和工作区移动等缺陷。B2-07 单独提交为 `b8d0050`：修正展开 diff 的 `inert` 方向，工具截断说明按当前语言显示；回归覆盖鼠标、键盘操作与同页语言切换。

Batch 2 已提交为 `f8917c48`，将设置元数据、只读策略、选项标签和来源值收口，生产设置目录不再初始化大型预览快照；清除跨层重复校验和失效字段，保留执行服务的安全边界。补齐 Runtime 诊断、预测错误码、Forge 中性类型、注册表区域兼容，以及账户、MCP、Skills、资源、表单、语音和无标记预览的语言行为。消息预测的旧 FeatureSettings 与新 Registry 两份预览源均保持默认关闭。

| Batch 2 验证 | 结果与范围 |
| --- | --- |
| Studio-host 独立切片 | 99/99 通过；prediction 错误码、Artifact 与工作区 |
| Desktop 独立切片 | 73/73 通过；session commands、Forge、GitHub/GitLab、Windows 内存、composition |
| Renderer 扩展切片 | 41 文件、392/392 通过，含字典与 B2-07；依赖闭包及 Renderer 编译通过 |
| `check -- --production` | exit 0，248.9 秒；架构、选择器、动效、编译、核心测试、Renderer/远端 Host/Web Host/沙箱 preload |
| `test:tooling` | 165 项，164 通过、1 跳过、0 失败 |
| `models:catalog:check` | 6,421 模型，目录版本 `e71dcf7da4f4f7de` |
| Runtime 定向回归 | 14 文件、169 通过、1 Windows 跳过；coding-agent 类型检查通过 |
| `omp:verify:patches` 完整干净重放 | exit 0；175 个测试进程，1,479 通过、7 条件跳过、0 失败；3 个 Python AST、格式、完整 workspace 类型和 CLI smoke 通过，vendor 恢复干净 |
| GUI 隔离验收 | M3/M4、M5、M6 × 受控真实分支、预览、`marks=off`，9/9 组合通过 |

Batch 2 最终 Runtime 身份为 `19.4.3-studio.30`，摘要 `sha256:808449bb59109883c7094d2a18d5881c55c6c662b0914de518ef24754fffea96`。Stats 测试在 D 盘临时 Home 中隔离配置，未修改生产路径解析。正式第三轮因 Windows 进程初始化错误 `0xC0000142` 中止，保存 vendor diff 并核对反向补丁后恢复；第四轮无额外产品修改，完整通过。日志与机器可读汇总保存在 D 盘构建缓存的 `omp-1943-b2-runtime-official-4.{log,json}`。

GUI 每个组合均在同一挂载页面执行 `zh → en → zh`，检查草稿文字、图片字节与身份、设置搜索、定时/采样草稿、Provider/工具规则草稿及 760×900 英文布局；无标记模式检查演示提示，M5 检查 MCP 挂载/卸载和表单，M6 检查诊断、音色和 GitLab 资源入口。这里的“受控真实分支”使用隔离 typed client；不是新版本安装包、真实账号、付费模型、macOS/Linux 或 SSH 验收，M7 旧 Canary 不能替代当前源码的真机证据。

### Batch 3 模块化整改

本批已完成授权的五项结构调整和对应门禁，独立于 Batch 1/2 提交：

- Runtime 启动生命周期留在 `host/bootstrap.ts`，服务图与 Agent / TAN / OMFG 适配分别进入 `runtime-services.ts`、`agent-adapters.ts`、`task-adapters.ts`；审批观察者共用 `approval-observer.ts`，按 SessionSlot 重绑，配置服务仅释放一次。Runtime ports 保留单一模块安装入口。
- Host Facade 将评测、Runtime 事件和诊断分别拆到 `evaluations.ts`、`runtime-events.ts`、`runtime-diagnostics.ts`。各领域声明精确操作集合，统一本地命令受理与幂等路径，保留安装写锁、连接同步、终态回执和 Git 刷新顺序；重放不重复执行操作。
- Dispatcher 使用早返回和清晰分支，领域错误继承 `StudioDomainError`，继续携带原有错误码、重试标志和详细信息。
- 模型 `models.yml` / `config.yml` 统一通过 YAML 文档节点编辑，Provider 预览与 Host 保存共用映射，保留未知字段、未修改节点的注释和 CRLF；共用对象写成独立节点，避免生成读取端禁用的 YAML alias。Host 显式传入环境变量识别逻辑，保存时继续保留已设置的小写变量引用，切换为空 API Key 时清除旧引用。桌面 `runtime-session.ts` 只协调居民池，单 Worker 的启动、恢复与关闭移到 `single-runtime-worker.ts`，共用类型和工具独立，移除失效的 idle 字段并改用 options 参数。
- Stats 使用 `database-context.ts` 解除数据库与 rollup 循环依赖，工具来源显式传入 SQL 构造；三个反汇编引擎复用 Python 分页和 checkpoint helper，包括 Binja 直接传输路径；队列富文本对账迁入 overlay，原生接缝只保留注册钩子。

| Batch 3 验证 | 结果与范围 |
| --- | --- |
| Host-client-api | 全量测试文件通过；补充环境变量凭据修复后，模型适配、模型参数及 Provider 草稿映射三个切片复查通过 |
| Desktop 生命周期与安装 | 145/145 通过，覆盖单 Worker、居民池、composition 与安装产物发现；生产门禁再次覆盖核心生命周期 |
| Renderer 模型页与 YAML | 2 文件、51/51 通过，覆盖预览角色键盘操作、Host 不写入及 YAML 文本结果；表单命令与搜索配置切片亦通过 |
| `check -- --production` | exit 0，674.6 秒；全部静态规则、编译、核心包、38 个 Renderer 文件及 Renderer/远端 Host/Web Host/沙箱 preload 产物通过 |
| `test:tooling` | exit 0，165 项，164 通过、1 Windows 条件跳过、0 失败；283.0 秒。ACP 测试夹具修复后，补丁/overlay/协议工具 30/30 通过，最终 `studio.33` 身份与能力哈希 20/20 通过 |
| `models:catalog:check` | 6,421 模型，目录版本 `e71dcf7da4f4f7de` |
| Runtime 定向回归 | 启动、服务与分发 14 文件、218 项通过；Stats/Python/队列 7 文件、26 通过、1 Windows 条件跳过，IDA checkpoint 脚本通过 |
| `omp:verify:patches` 完整干净重放 | 第六轮 exit 0，853.5 秒；175 个测试进程，1,483 通过、7 条件跳过、0 失败；3 个 Python AST、7,888 文件格式、23 项 workspace 类型检查及 CLI smoke 通过，vendor 自动恢复干净 |

Desktop 的祖先产物发现测试曾受到 D 盘缓存祖先目录的真实旧工件影响；测试保留祖先发现断言，并将 locator 候选限制到本测试的临时根内，不更改生产选择规则或夹具版本。模型页测试改为等待角色面板显示后，在该面板内查询按钮，避免对隐藏面板执行全页可访问性查询；键盘选择、无 Host 写入和 YAML 结果断言保持。

首次 Runtime 完整重放在 `acp-lazy-startup.test.ts` 停止：同一测试进程连续启动 RPC / RPC-UI，测试桩在 Runtime 消费 stdin 前抛出 STOP，Windows 的 NUL stdin 偶发尚未释放单例 reader，下一次启动报 `ReadableStream is locked`。原样定向复现三次出现一次失败，显式 EOF 的三次均通过。现仅在设置检查 helper 中为每次启动提供独立、已关闭的输入流，并在 `finally` 恢复 spy；生产 stdin、原 STOP / 设置断言和超时均保持。修复后按正式 runner 默认 stdin 再跑三次，均为 11/11，coding-agent 类型检查通过。

第二轮在 Windows 工作区迁移测试中遇到会话归档目录重命名 `EPERM`。原测试定向三次均通过，额外诊断样本在重命名前捕获到的读取流均已关闭，未确认该失败的根因；没有为此增加产品重试、延时或改动断言。该轮外层 PowerShell 曾异常退出，但验证子进程继续运行；保留真实 node 进程句柄取得退出码 1，官方清理后 vendor 干净。第三轮在系统重启时中断，无最终退出记录；恢复后核对 674 个源文件与 `studio.33` 备份逐字节一致、反向补丁检查通过，再恢复干净 vendor。第四轮沿用相同源码，由 D 盘启动器直接调用官方验证脚本并记录其真实退出码。

第四轮 pi-ai 类型检查报告 `memory allocation of 131072 bytes failed`（Bun exit 9），清理期间 Git 也因进程初始化失败退出。已保存剩余 diff，确认 218 个接缝文件与既有 `studio.33` 备份逐字节一致且反向补丁检查通过，再安全恢复干净 vendor。退出证据为 `omp-1943-b3-runtime-official-4-exit.json`，恢复证据为 `omp-1943-b3-runtime-recovery-4.json`。第五轮在生成 transcript viewer 时报告 Bun `unknown error`，官方清理完成；该生成步骤原样单独复查通过。

第六轮保持同一份源码与官方门禁，完整通过；工作区迁移与 ACP 启动两处均在该轮通过。机器可读结果和完整日志为 D 盘构建缓存的 `omp-1943-b3-runtime-official-6.{json,log}`，真实退出码为同名前缀的 `-exit.json`，最终独立 vendor status 为空。7 项条件跳过来自未启用的 Python／浏览器／桌面集成测试，以及 Windows 不适用的 Bash／短 socket／watchdog 路径。

Batch 3 提交时的 Runtime 身份为 `19.4.3-studio.33`，摘要 `sha256:0104835c67788df0b8f4012f82a0870538ca2d97dad0ccac2bc02dd65ebe13a0`，456 个 overlay 文件与四份接缝补丁已回收。已通过的根层生产门禁之后仅增加 ACP 测试夹具修复与派生 Runtime 版本更新；该身份、协议和完整 Runtime 重放均覆盖这些变动。

首轮生产检查的两个 Renderer 用例超时，首轮工具检查的 Bun 启动也达到 30 秒超时。最终生产与工具检查均将各自验证进程限制到两个逻辑核；既有生产检查入口随可用核数降低并行度，未调整测试超时或行为断言。根层日志保存在 D 盘构建缓存的 `omp-1943-b3-*.log`。本批未生成新安装包 Canary，也未追加真实账户、macOS/Linux 或 SSH 验收；B2 的 GUI 覆盖与上述 M7 历史证据不能扩大解释。

### 合入前回归修复（2026-12-07）

修复 YAML 父段缺失或为 null 时角色清空、删除、重新赋值及 Web Search 空字段保存失败；工具拦截规则从单工具编辑为多工具时保存数组，单工具字符串仍兼容。诊断采集锁随会话和 active 切换重置，旧请求不能释放当前请求的锁；安装写锁在终态回执同步派发前释放，成功和失败都允许订阅者立即发起后续命令。未知查询通过公开 facade 保留 `COMMAND_UNKNOWN`。

评测服务的显式错误统一为本地化 `SessionControlError`；commit、archive、evaluation、prediction 的输入错误统一为 `StudioFrameError`。extensionLinks、WebMCP 和 computerWorkspace 命令补齐必要字段及超时检查，Computer consumerId 检查只保留在协议层。BTW 关闭不支持提交的秘密输入，`/schedule cancel` 仅接受正安全整数。删除桌面空壳 `armIdleTimer` 及调用，将居民协调器 `launchWorker` 的八个位置参数改为 options；整理类型导入与过期功能索引。

本轮 Runtime 为 `19.4.3-studio.35`，摘要 `sha256:9f14a1581ccd20d06318982f2de74226ef8f65db0656fd35d44424608262433c`。按本轮要求只做受影响切片、类型和补丁验证，不重复完整生产构建、全量 Runtime 或 GUI 验收；先前 Batch 3 的完整结果只代表 `studio.33`。

验证：Host 的 `omp-models-adapter`、`facade-tasks`、`runtime-mirror`，Renderer 的 `ToolInterceptorRulesEditor`、`DiagnosticsPage`、`command-manifest`、`BtwDraft`，Desktop 的 `runtime-session`、`runtime-multi-session`、`runtime-residents` 均经 `scripts/check.mjs` 定向执行并通过依赖编译。Runtime 的 `studio-m4-protocol`、`studio-evaluation-workspace`、`studio-computer-workspace` 共 36/36 通过，coding-agent 类型检查覆盖 6,460 文件无错误。首次临时重放在提示词生成的 30 秒进程超时处停止，放宽临时执行器的进程等待后生成通过；修正新增测试的字面量类型后通过上述类型与用例检查，测试断言及用例超时未改变。最终 regen 回收全部改动，456 个 overlay 文件逐字节一致、四份反向补丁检查通过，vendor 恢复干净。

最终架构与协议镜像、源码 pin、overlay/协议工具测试通过。能力哈希检查首次因 vendor 已恢复而缺少模块，在重新施加最终补丁后 `runtime-artifact.test.mjs` 20/20 通过并恢复干净；四份最终补丁均可从干净 vendor 重新施加。证据位于 D 盘构建缓存 `omp-1943-review-{host,renderer,desktop,runtime-final,identity-final}.log`，备份为 `omp-1943-review-fixes-before.zip`。

### 输入、引用与模型配置补齐（2026-12-08）

本次接续 AskImages 审查，确认纯文本回答框保留 `secrets={false}`，完成以下七项适配：

- 严格审批使用平台快捷键，忽略普通 Enter、IME 组合输入和额外修饰键；提及与命令菜单优先处理自身按键。
- 清空草稿、中断及退出接入原生偏好，冷读覆盖全局与项目配置；确认框管理焦点并支持即时语言切换，忙碌退出不重复确认。
- OAuth 本地注销后保留服务商撤销错误，自动刷新不清除警告；预览只模拟本地 UI。
- 自定义模型和目录覆盖均支持新增请求兼容字段、thinking 格式、音色和语音格式；显式 false、恢复继承和未知 YAML 字段保留经往返测试验证。
- 引用菜单按分类展示并维持键盘顺序；原生目录连续补全、命名空间、URI 和显式秘密元数据读取保持各自语义。
- 主 Composer 只将可用的本地 Agent 开头地址作为收件人，排除 main/advisor/peer、只读和不可恢复实例；预览私发仅更新本地状态。发送回执后按完整文档比对，避免清掉等待期间编辑的附件。
- 长文本先检测秘密，再提供包裹块、折叠芯片、展开编辑、会话文件四种方式；秘密内容禁止保存普通文件。媒体导入显示进度并可取消，附件按不超过约 512 KiB 的二进制块传输，Runtime 限制总量 64 MiB 并清理中止或关闭时的暂存文件。

输入校验收口在 `validateRuntimeViewOperation`；Runtime 仍使用原生 UnifiedMentionEngine 和会话 local 资源目录。引用引擎从 `sessionManager.getCwd()` 读取当前目录，输出普通文本标签。新增 query 经协议镜像同步，补丁由 regen 生成。当前 Runtime 身份为 `19.4.3-studio.1`，四份接缝补丁没有新增差异。

2026-12-08 按项目负责人要求，将本轮开发版本 `19.4.3-studio.40` 重编号为 `19.4.3-studio.1`。仅同步 series 与 Runtime 握手中的版本号，功能源码和补丁摘要保持不变；下列测试记录保留执行时的 `studio.40`，既有二进制和签名产物未改写。

开发验收入口为 `runtime-migration-harness.html?surface=composer`，使用正式组件和隔离 typed client；另覆盖 `&preview=1&marks=off`。同一页面执行 `zh → en → zh`，检查草稿、图片与粘贴芯片身份、收件人状态，打开的确认框和粘贴预览也能即时切换。截图保存在本地 `output/playwright/{real,preview}-*.png`；受控客户端不等于真实 Host、服务商撤销或 SSH 验收。

本轮通过 Renderer 专项（严格审批、焦点、四种长粘贴、秘密保护、视频取消、账户警告、模型配置及 i18n）、Host 偏好与 YAML 往返、Desktop 退出行为，以及最终 `studio.40` 的 `check -- --production`（187.5 秒）。UI 共有 36 张截图，含 760×900 英文窄窗与键盘选中项可见性。生产检查通过时，测试进程设置 `GIT_CEILING_DIRECTORIES=D:/Project/omp-studio/tmp/build-cache/temp`，防止项目盘临时目录中的非 Git 夹具继承父仓库忽略规则；没有修改 Time Travel 产品代码或放宽断言。

Runtime 检查前按冻结锁文件同步本机依赖（原本装有 oxfmt 0.65.0，锁文件要求 0.80.0），并从当前施加补丁的源码构建 Windows x64 native addon；旧 addon 缺少 `ShellVisualization.restore`。这些依赖和产物不入库。本轮未验证 macOS/Linux 真机、真实 SSH、真实供应商撤销授权，也未生成签名安装包。

最终 `studio.40` 的 `omp:verify:patches` 从干净 vendor 完整通过：463 个 overlay、4 份接缝补丁；格式检查、全 Runtime 包类型检查、3 个 Python Worker 语法、176 套 / 1,498 项测试（1,491 通过、7 跳过、0 失败）及 CLI 冒烟通过，脚本结束后 vendor 恢复干净。最终 `test:tooling` 为 164 通过、1 跳过、0 失败。原始日志、失败诊断和机器可读摘要位于本地 `tmp/askimages-handoff/`。

## Runtime、架构与工作台

- M1 修复 Ghidra Worker 的 Python 字符串语法、设置首进 `files` 加载及来源徽章，并隔离 Renderer 的 vendor 图形源码编译边界；M2 对齐新上游目录、Bun / Rust 工具链、原生线程和并发工具模型。IDA、Ghidra、Binary Ninja Worker 增加 `ast.parse` 门禁。
- M3 直接消费上游 `orderedSettings()` 统一元数据，收口 `settings.registry.read`、`settings.value.set`、`settings.override.clear`，按用途分组、搜索并显示 `default` / `user` / `project` / `env` / `overlay` / `runtime` 来源。敏感设置只返回配置状态和来源。`scripts/sync-studio-protocol.mjs` 从契约生成 Runtime 镜像，Workbench 以领域表注册校验和处理器；Facade 拆为 `shared` / `runtime` / `history` / `models` / `workspace`，Host 模式拆为 `host/` 下的启动、监督、会话重建和 Eval 桥接模块。
- M4 接入 RichText / Secrets 元数据通道和粘贴拦截，临时秘密以无值锁芯片流转，原子引用绑定到所属会话；对话 `$$IMG1$$` 支持内联芯片和悬浮预览。Bash / Eval `ToolCommandDispatch` 提供已落盘文件变更，嵌套或失败工具仍保留父调用身份。审批复用原生 `ApprovalBroker`，并发按 `AgentTool.effect` / `earlierSettled` 对齐；Browser Relay v2 覆盖 JavaScript、文件选择和下载三类弹窗。系统及提示模板适配 Jinja2。
- M5 接入 `/schedule` 增查消及待发提示对空闲回收的阻塞，`/sampling` 覆盖与恢复继承、OAuth 账户 Pin、`:fast` 档位和 `--preset`；MCP Elicitation 支持接受、拒绝、取消，动态挂载随进程结束；Learned Skills 显示来源并允许忘记；焦点子代理 slash 使用明确目标和 generation，Peers 显示当前树及跨项目名册。
- M6 对齐 Provider 引擎、`providerIcons`、`auth.encrypt` 诊断，增加 `wm-bench` / `size-bench` 与有界 `diagnostics.debug.capture`；Git / GitLab 使用 Forge-Neutral 语义，工作区移动经 `workspace.move`。Live 动态列出全部 26 个音色，设置提供 `speech.cloud`，账户显示 Copilot AI 积分；工具拦截规则由 `ToolInterceptorRulesEditor` 编辑，内部资源通过 `git://`、`session://`、`mr://` 打开。
- M7 Canary 发现 Windows 编译大体积 Runtime 时 `CreateProcessW` / `spawnBreakaway` 会阻塞调用方约 6 秒，而先启动的 daemon 会在原有 3 秒 idle grace 到期后退出，导致调用方无法拨号。`daemon/server.ts` 现在对尚无认证客户端的首次启动保留至少 15 秒，首次认证 hello 后恢复原有 idle grace；不增加公共配置或协议。真实 daemon 回归以 50 ms 普通 idle grace 等待 1,000 ms 再连接，并确认断开后 3 秒内以 0 退出。

功能到代码的当前地图见 [`doc/feature-index.md`](../../doc/feature-index.md) 的「OMP 19.4.3 适配入口」。

## Seam 瘦身与架构结算

以下从 Git 基线 `2dffd7ba`（`v19.2.1` / `studio.22`）与 M7 验收工作树（`studio.25`）逐项计算，保留该阶段的历史结算，不包含后续 Batch 1/2/3 整改。接缝文件数为四份 patch 的唯一 `diff --git` 路径；patch 行数包含文件头、上下文和增删行。Overlay 总数包含生产源码、测试及生成镜像，因此与只数 `src/` 的口径不同。M7 patch 已包含 daemon 修改，不能用 M6 HEAD 的旧值代替。

| 指标 | 基线 | 最终 `19.4.3-studio.25` | 变化 |
| --- | ---: | ---: | ---: |
| Seam 分组 | 4 | 4 | 0 |
| 唯一 Seam 文件 | 180 | 213 | +33 |
| 四份 patch 总行数 | 16,600 | 17,403 | +803 |
| patch 新增 / 删除行（不含 `+++` / `---` 文件头） | 7,482 / 1,229 | 7,660 / 1,396 | +178 / +167 |
| Overlay 全部文件 | 326 | 448 | +122 |
| Overlay `src/` 文件 | 199 | 305 | +106 |
| Overlay `test/` 文件 | 127 | 143 | +16 |
| `settings/` 下版本化 `runtime\d+` 生产文件 | 4 | 0 | -4 |
| 旧深层上游 → Studio 反向导入文件 / 模块配对 | 17 / 20 | 0 / 0 | 全部倒置 |

本轮包含 M2–M6 新能力与上游路径变化，接缝净文件数和行数实际增长；瘦身结算指所有权收口、旧平行实现删除和深层依赖清零，并不宣称 patch 总量下降。反向导入口径排除 `cli.ts` / `main.ts` / `sdk.ts` 组合根；组合根的明确注入仍由架构测试逐对登记。计数脚本及逐路径 JSON 留在本地证据目录的 `migration-counts.py` / `migration-counts.json`。

| 结算类别 | 最终落点与保留理由 |
| --- | --- |
| 保留：Desktop 原生安全红线 | 四个 Rust 文件 `crates/natives/src/desktop/{ax,frame,mod,types}.rs` 保留 observation-only、捕获几何反算及撤销控制后的输入 drain 屏障；TypeScript 不能等价替代。 |
| 保留：VCS 原子确认 | `crates/vcs/src/git/{mutate,types}.rs`、`crates/natives/src/vcs.rs` 保留 `expectedTree` 和 hook 后树校验；稳定队列对象身份 / 伴随消息原子组、selective commit `PreparedSelection`、Python 串行上下文内原子 checkpoint 均保留。 |
| 重落点：v19.4.3 上游变化 | 会话维护、线程 / 工具、CLI 路由、转录与 Browser Relay 的路径和 API 按固定正式标签迁移；保留仍反映真实行为差异的上游断言，只有 Studio 专属回归迁入 `studio-*` 测试。 |
| 上游吸收 | `ApprovalBroker` 和 Browser Relay v2 复用原生机制，Studio 只提供 typed adapter、交互投影和生命周期接入，不保留平行的审批 / Relay 协议。 |
| 迁入 Overlay：浏览器原语与业务所有权 | 上游不存在的 `tools/html-form/model.ts`、`ui/transcript/figures/svg-source.ts`；`CommitDraftStore` 位于 `services/commit-drafts.ts`，`recreateSession` 位于 `host/session-recreate.ts`，标题服务位于 `services/session-titles-service.ts`。 |
| 迁入 Overlay：六类 Seam Port 实现 | SessionQueuePort、ApprovalToolPort、BrowserHostAdapter、ComputerObservationPort、CommitConfirmationPort、DisasmWorkerPort 的 Studio 业务实现留在 Overlay；上游仅留薄接口 / 注册接缝。`runtime-ports.ts` 在组合根安装注入，旧深层反向导入归零。 |
| 删除 | `auto-graph/{chart-plan,chart-svg,table-data}.ts` 三处类型污染 patch；重复的 `expectedHead: ""` 特例；无人消费的旧 PTY `waitingConsoles` / `subscribePtyInputWait` / `readPtyInputWaits` 注册表；四份按 Runtime 版本命名的设置文件。 |
| 新增：Canary 实测修复 | `daemon/server.ts` 首客户端启动宽限与 `studio-daemon-smoke.test.ts` 真进程回归；接缝分组登记在 `scripts/omp-seam.mjs`，只通过标准 regen 生成 patch。 |

## 已确认暂不迁移：扩展 Composer 钩子与自定义 UI

**2026-11-27 项目负责人确认的范围决定继续有效。** 本轮不接入 `ctx.ui.composer` 的 `addKeyHandler`、`addDecorator`、`setSubmitTransform`、`setShape`，也不把 `ctx.ui.custom()` 的终端组件、`fullscreen`、`onHandle({ closed, close })` 及生命周期桥接成 React 自定义界面。

`remote-extension-ui.ts` 保持可选 Composer 能力检测和明确的中英文 custom 不支持提示，预先取消不创建界面或伪造句柄。该边界不影响 Studio 自有 Composer、图片、秘密芯片、标准 Ask / 表单 / 审批，也不代表禁用所有扩展；原始决定及原因见 [19.2.1 迁移报告](omp-19.2.1.md)。

## §7.1 源码、目录与生产门禁

M7-A2 在最终 `studio.25` 源码上顺序完成下列门禁，权威原始记录为本机 `D:\Project\omp-studio\tmp\build-cache\temp\m7-evidence\m7-canary-and-gates.md`。失败的诊断尝试保留日志，不计为通过。

| 门禁 | 最终结果 | 耗时 / 精确口径 |
| --- | --- | --- |
| 独立干净 patch 重放 | exit 0 | 1,140 秒；175 套 / 1,472 项，1,465 通过、0 失败、7 跳过 |
| `models:catalog:check` | exit 0 | 9 秒；6,421 模型，目录版本 `e71dcf7da4f4f7de` |
| `check -- --production` | exit 0 | wall 298 秒，检查器 294.5 秒；架构、选择器 / 动效、全编译、核心测试、Renderer、沙箱 preload、远端 Host 和 Web Host |
| `test:tooling` | exit 0 | 153 秒；162 项，161 通过、0 失败、1 跳过 |
| `sync-studio-protocol.mjs --check` | exit 0 | 4 秒；80 文件 / 878 声明一致 |

重放包括 `check:ts`、`gen:prompts`（287 个声明 / 13 个 judge 资源）、三个 Python Worker 的 `ast.parse`，以及 CLI `--version`、`--help`、`stats --help`、`--smoke-test`。首轮重放的 JS Eval Worker 初始化冒烟超时后，未改源码或放宽超时，完整从干净树重跑通过。Production 与 tooling 使用标准 `omp:overlay:apply` 后的输入：前者需要 Studio 的 `svg-source.ts`，后者需导入 `studio/bridge-protocol.ts`；直接以未应用 fork 的 vendor 执行所产生的缺文件失败不属于源码通过证据。

专项 daemon 最终回归为 8 通过、0 失败、10 个上游 Windows 跳过。额外广泛上游探查为 89 通过、47 跳过、2 失败；两项分别是 Windows 删除 daemon 临时目录的 EBUSY，以及非共享 LSP 启动未在 20 秒内记录 PID。两项均在未修改的上游 server 对照中原样复现，明确保留在 `a2-before-fix-controls.log`，不伪称完整上游全部测试通过。

M7-B 更新开发 harness 后，于 2026-12-06 对同一 `studio.25` 再次顺序执行以下四项，全部 exit 0。五个 M7-A2 Runtime / patch 文件在复核前后的 SHA-256 完全一致，harness 更新没有改变 Runtime 身份；原始命令、UTC 时间与 wall 耗时见本地 `gui-acceptance/final-gates.json`。

| M7-B 最终复核 | 结果 | Wall 秒 / 精确口径 |
| --- | --- | --- |
| `sync-studio-protocol.mjs --check` | exit 0 | 4.257；80 文件 / 878 声明一致 |
| `npm run check -- --production` | exit 0 | 296.901；检查器 293.2 秒，全部检查通过 |
| `npm run test:tooling` | exit 0 | 151.712；162 项，161 通过、0 失败、1 跳过 |
| `npm run models:catalog:check` | exit 0 | 6.773；6,421 模型，版本 `e71dcf7da4f4f7de` |

## §7.2 Windows x64 Canary

最终本地产物位于 `D:\Project\omp-studio\tmp\build-cache\temp\m7-canary\omp-19.4.3-studio.25-win32-x64`。`omp.exe` 为 PE x64，335,623,168 字节，SHA-256 为 `b692dd6efa00b010690384ccd5a303a615a752b84af81d5cc8af7539c861a27c`；`--version`、`--smoke-test` 及独立 `probeRuntimeIdentity` 全部通过。

使用隔离开发密钥 `omp-studio-local`，经生产 Runtime Installer 独立验证 Ed25519 签名、SHA-256 和全部必需文件覆盖（2 个 checksum 文件）。能力摘要 `sha256:0405ed8dcf841d54d1113535abe415ee0cd17c54b3c8a31aef49e41be478059d`，命令清单摘要 `sha256:15f89d13fd66037aa686f4b4bd885f38a88b042731a701cc0e1c6f88ed35b14c`。`crates/web` 的 `omp-web` 已链接进 native addon，并以本地 HTML、零网络请求验证基地址解析和脚本移除；addon SHA-256 为 `fb9b1bb07b4bf12ae3d26fc7e4d4921924342dea033d91401dd8cbcb2933239f`。

| Bridge 探针 | 结果 | 毫秒 |
| --- | --- | ---: |
| 1 统一设置注册表 | 通过 | 238 |
| 2 Secrets 粘贴检测及元数据 | 通过 | 10 |
| 3 定时提示与空闲回收阻塞 | 通过 | 306,052 |
| 4 会话采样覆盖 | 通过 | 11 |
| 5 MCP 动态状态及可拒绝 Elicitation | 通过 | 124 |
| 6 Managed / Learned Skills | 通过 | 2 |
| 7 Browser Relay v2 握手及下载 RPC | 通过 | 6,889 |
| 8 反汇编后端状态及 Python Workers | 通过 | 350 |
| 9 WM / Size Bench 规格 | 通过 | 9 |
| 10 有界、脱敏的进程诊断 | 通过 | 156 |
| 11 优雅退出及后代清理 | 通过 | 5,901 |

共 11/11 通过。探针 3 有 306,049 ms 无 Bridge 操作，超过 300,000 ms 回收阈值，仍保持待发提示、Worker 常驻及 generation，随后取消并还原状态。探针 8 读取实际后端状态及三个 Worker 语法，不等于持商业许可证的逆向分析。探针 9 只校验规格，不执行计费推理。探针 10 检查资源字节 / 哈希与诊断边界；探针 11 确认退出 `code: 0, signal: null` 及零残留跟踪 / 二进制进程。

## §7.3 浏览器 GUI 验收

入口为 `apps/renderer/runtime-migration-harness.html?surface=m3m4`、`?surface=m5`、`?surface=m6`，均只在开发模式使用真实 Studio 组件与隔离 typed client，不进入生产导航或 Vite 打包输入。受控真实数据路径用于验证读写参数、回执和状态；预览由各组件 fixture 提供。浏览器测试不能替代真实 Host 或外部服务端到端验收。

每页分别覆盖默认受控真实、`&preview=1`、`&preview=1&marks=off`，在同一已挂载页执行 `zh → en → zh`，检查用户草稿、图片 ID / 字节、秘密锁芯片 ID 和原编辑器 DOM 身份，且界面标签随语言立即变化。英文窄窗为 760×900，检查文档横向宽度和主要操作可见范围；设置标签采用正式横向滚动 / 全标签选择控件。

2026-12-06 最终 Chromium 矩阵共 **9/9 组合、261 项断言通过**，保存 24 张截图。下表每个数字均为该模式下通过的断言数；九页均为零 console error、零 uncaught page error，窄窗均测得 `scrollWidth = innerWidth = 760`，可用主要操作没有横向裁切。

| 表面 | 受控真实 | Preview 有标记 | Preview `marks=off` | 功能检查 |
| --- | ---: | ---: | ---: | --- |
| `m3m4` | 32/32 | 32/32 | 32/32 | 首进 `files` 有 30 余项控件、11 个设置组全部加载、六类来源徽章、配置键搜索及语言往返后保留；`$$IMG1$$` 内联与已加载悬浮图；Bash / Eval 失败嵌套调用的已落盘文件卡与父身份 |
| `m5` | 30/30 | 30/30 | 30/30 | 定时提示增查、采样应用 / 恢复继承、账户 Pin、Fast 保留、MCP 动态挂载 / 卸载及 Elicitation 接受 / 拒绝 / 取消、Learned Skills 来源、焦点子代理 `/usage` 与 Peers 展开 |
| `m6` | 25/25 | 25/25 | 25/25 | Provider 图标 / 拦截规则草稿、WM / Size Bench 展开、`auth.encrypt` 诊断、26 个 Live 音色、诊断采集资源与 GitLab 内部阅读器 |

全部九页均实际输入用户草稿、保留同一图片和秘密芯片并执行语言往返；编辑器及秘密芯片 DOM 节点保持连接。秘密粘贴原文没有出现在 DOM 文本 / 属性、`text/plain` 或富文本复制数据中，芯片不带秘密 `title`。M5 的定时 / 采样草稿和 M6 的 Provider / 规则草稿均经完整往返核对；设置搜索也经完整往返保留。Preview 有标记模式显示演示标记，三页 `marks=off` 均无演示徽章或演示 toast，受控真实页也无演示标记。

完整矩阵、探针、截图及最终门禁日志统一保存在 `D:\Project\omp-studio\tmp\build-cache\temp\m7-evidence\gui-acceptance\`，不提交。`PREVIEW_MODE_SWITCH_ENABLED = false` 保持不变；开发入口通过已有 Provider 的测试注入能力覆盖 fixture，不引入第二个生产预览开关。

验收结束后关闭独立 Playwright 会话及其 Chromium 后代，停止本轮 Vite；`gui-cleanup.json` 记录临时端口 `45797` 零监听、已跟踪浏览器 / Vite 后代零残留。

## 平台与外部环境边界

已验证本机 Windows x64 Runtime / native addon / 签名 Canary、隔离真实 Bridge，以及 Chromium 开发页面；本轮没有生成或安装正式桌面安装包。以下需在对应环境继续验收，不由本机测试替代：

- macOS：`chromeDialogs` 的 Accessibility 实际操作、Apple Silicon 原生构建 / 签名 / 安装及系统权限。
- Linux：seccomp 进程树跟踪、AppImage / deb 安装与权限、X11 / Wayland 实际窗口行为。
- Windows ARM64：本机架构、原生 addon 与安装启动。
- 外部服务：真实第三方 OAuth、认证 GitLab `glab`、生产 MCP 服务、Binary Ninja / Ghidra 所需商业或授权环境、真实麦克风和云语音 API、真实 SSH 远端端到端。

全部显式 npm / node / bun 命令经指定 D 盘缓存包装器，临时配置、截图、日志、Canary 和预编辑快照只落指定 D 盘目录。最终按逐文件比对及反向 patch / 受管 Overlay 清理恢复 vendor 为上述上游 pin，保留 `node_modules` 与 `.node` 原生产物；主仓只提交 M7 源码和归档文档。
