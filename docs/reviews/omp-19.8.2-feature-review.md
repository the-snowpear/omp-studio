# OMP 19.8.2 功能对照审查

2026-12-19（北京时间） · Windows x64 · Studio `0.2.19` · Runtime `19.8.2-studio.1`

## 集成后的复审

复查了从 `daaba863` 到 `9bf2de1b` 的上游迁移及首轮补齐，再复查修复提交至 `908bf48c`。以 [上游固定版本](../../omp-patch/upstream.json) 的实际行为为准。先用失败用例定位，再从输入框、桌面投递、Host、Bridge、原生会话和归档分别检查。表中只列本次复审新增的发现。

| 场景 | 复现结果与修复 | 回归入口 |
|---|---|---|
| 命令与草稿 | `/schedule cancel all except #7` 会触发全部取消。现在完整读取取消对象。采样指令不再截掉尾部参数，`/sampling top_p` 读取有效值。状态查询和失败的原生命令不会变成提示词。 | [命令分发](../../apps/renderer/src/composer/command-manifest.test.ts) |
| 目标 | 目标正在运行时再次设置会沿用旧目标或失败。显式 `/goal set` 随首条任务一起交付，保持富文本和附件。普通续聊不覆盖原目标，暂停时拒绝替换。桌面排队期间以实际投递时的会话为准。 | [投递与版本协商](../../apps/desktop/test/conversation-coordinator.test.ts)、[模式切换](../../omp-patch/overlay/packages/coding-agent/test/studio-mode-control-service.test.ts) |
| BTW 与子代理 | 切换话题可能卡在发送中，历史返回时可能标错会话。现在按发起读取的会话和话题接收结果，转交建议会使用原轮次图片。新旧 Runtime 按能力选择查询、分块或旧命令路径。后台代理通过上游会话句柄排队，读取音频时核对附件所属会话和目标代理。 | [旁路交互](../../apps/renderer/src/RuntimeUpgradeRouting.test.tsx)、[原生历史](../../omp-patch/overlay/packages/coding-agent/test/studio-btw-service.test.ts)、[代理投递](../../omp-patch/overlay/packages/coding-agent/test/studio-agent-hub-service.test.ts) |
| 大图与重连 | 带大图的分叉结果会超过单帧限制。新增双向协商、连续分片与有界重组。重连快照只带终态，重复请求使用原回执，避免再次执行。超出可传输范围会提示先核对会话。采样或定时表单的值域错误也会返回可读原因，连接继续可用。 | [套接字测试](../../omp-patch/overlay/packages/coding-agent/test/studio-bridge-server.test.ts)、[Host 重组](../../packages/studio-host/test/host-foundation.test.ts)、[重放](../../omp-patch/overlay/packages/coding-agent/test/studio-session-control-dispatcher.test.ts) |
| 回退、分叉与附件 | 恢复草稿时保留原始图像和可能被解析为控制指令的前缀。分叉采用上游整轮回退位置，跳过临时上传文件，在 Windows 长路径下复制实际的 `local://` 目录。跨会话上传不能拼接。 | [草稿恢复](../../apps/renderer/src/conversation/RewindFork.test.tsx)、[分叉](../../omp-patch/overlay/packages/coding-agent/test/studio-fork-service.test.ts)、[导入](../../omp-patch/overlay/packages/coding-agent/test/studio-composer-import.test.ts) |
| 表单与搜索 | 快速提交或跳过 Ask 时可能丢失刚粘贴的图片。现在等待图片就绪，已删除的附注不会被晚到的读取结果恢复。扩展搜索保留本地匹配项，远端查询失败可以重试，旧选项不能在新结果中提交。 | [表单图片](../../apps/renderer/src/deck/FormCard.test.tsx)、[扩展选择](../../omp-patch/overlay/packages/coding-agent/test/studio-remote-extension-ui.test.ts) |
| 语音与预设 | 不再用旧通话的解除静音结果控制新通话。保存语音配置只提交改动项。预设保存后列表读取失败只重试读取，修改名称会撤销旧确认，过期查询不能覆盖当前选择。 | [语音生命周期](../../apps/renderer/src/media/LiveAudioPane.test.tsx)、[预设交互](../../apps/renderer/src/models/ModelPresetsPane.test.tsx) |
| 回复用量 | 用户主动调用技能时可能不显示汇总。现在在线和归档都保留发起时间，代理分派、自动加载技能和 Live 转交不会重置用户的计时。 | [回复用量](../../apps/renderer/src/conversation/ReplyUsage.test.tsx)、[归档读取](../../packages/studio-host/test/session-archive-reader.test.ts) |
| 远端模型授权 | 仅比较 `studio.N` 使新版 `19.8.2-studio.1` 误判为低于 `19.5.0-studio.39`。现按完整 Runtime 版本判断，保留 Studio 构建标识和原有隔离要求。 | [网关接管和撤权](../../apps/desktop/test/gateway-attachment.test.ts)、[原生模型请求](../../omp-patch/overlay/packages/coding-agent/test/studio-model-gateway.test.ts) |
| 退出与工作树 | 在最终退出阶段，Runtime 等待桌面确认删除有改动的工作树，Host 等待退出完成，导致请求超时。复用 `01bce366` 的修复，只在 `runtime.quiescing` 后取消由 GUI 持有的破坏性确认。正常的关闭确认和终端交互保持原行为。桌面验收现在进入子会话核对工作树归属和下次创建资格。 | [退出握手](../../packages/studio-host/test/host-foundation.test.ts)、[并发启动与关闭顺序](../../apps/desktop/test/runtime-multi-session.test.ts)、[桌面验收](../../scripts/full-gui-e2e.mjs) |
| 窗口释放会话 | 桌面先断开时，Host 会把随后到达的 `context.close` 当成新工作拒绝，导致退出日志反复报告“Host 正在停止”。退出阶段只允许释放这个连接已有的视图，先移除登记再异步关闭。新建视图仍会被拒绝。 | [共享 Host 生命周期](../../apps/desktop/test/shared-host-mode.test.ts) |
| 打包 | Bun 可运行的参数属性语法导致 Node 生成能力清单失败。已改为显式字段，按生产安装流程核对签名、校验和、版本和能力哈希。 | [产物验证](../../scripts/runtime-artifact.test.mjs) |

### 复审验证

- 未发布的 Runtime 保留 `19.8.2-studio.1`，桌面应用仍为 `0.2.19`。最终[补丁摘要](../../omp-patch/patches/series.json)为 `sha256:df754952efbc6693734be72dc1e40c2437fc478c23e62534d217dad29530cfff`。用单独 Git 索引比对了四组接缝涉及的 270 个上游文件，逐文件核对了 485 个 Studio 文件。
- `npm run omp:verify:patches` 从干净子模块完整重放。187 组测试共通过 1,778 项，跳过 6 项，失败 0 项。跳过项涉及解释器及扩展、浏览器观察、进程监测和文件权限。格式、类型、冒烟和还原通过。与首轮核对，15 条 lint 警告的文件、规则和说明都没有变化。
- `runtime:verify-source`、`protocol:sync:check` 和 `models:catalog:check` 确认了上游提交、84 个协议文件中的 1,079 个声明和 6,639 条模型记录。
- `npm run check -- --production` 通过架构规则、编译、核心测试及 Renderer、preload、Web Host 和远端 Host 构建。`npm run check -- --only packages --all` 通过全部非渲染包测试。
- `npm run check -- --only renderer --all` 最终通过全部 436 个测试文件。首轮全量检查有两处等待超时，对应的 21 个测试单独重跑均通过。针对 `/local` 补充了对异步面板加载和正文就绪的等待，并检查只打开指定文档一次。
- Windows x64 实测使用临时签名和独立安装目录。握手、安装器签名验证、二进制校验和及能力哈希一致。`test:tooling` 通过 177 项，跳过仅适用于 Linux 的 AppImage 用例。
- Host 退出用例在修复前得到 `OUTCOME_UNKNOWN`。只编译 TypeScript 后，桌面加载的 Web Host 仍是旧版。文件保留了，但首个子进程在超过 5 秒后收到 `SIGTERM`。重建 Web Host 和远端 Host 后，`node scripts/full-gui-e2e.mjs --dirty-worktree` 保留了新增文件，四个驻留 Runtime 均以 `0` 退出。本机两次运行从首次请求停止到最后一个进程退出分别用了 5,188 毫秒和 364 毫秒。用同一份完好文件配合两次日志复核，专项检查拒绝了强制退出记录。
- 修复共享 Host 关闭视图的顺序后，再跑默认桌面流程和 `--dirty-worktree` 专项。两次均未再出现关闭视图时的“Host 正在停止”警告，两组各四个驻留进程正常退出。前者移除干净工作树，后者保留未提交文件。两次退出分别用了 521 毫秒和 413 毫秒，仅为此次运行记录。
- 并行测试曾在连续两次事件缺口时超时。追踪到一次测试管道握手耗时 1,937 毫秒，剩余时间小于第二次恢复所需的 250 毫秒等待。连接和恢复改为分开计时。独立对照中，延迟连接准备 2,150 毫秒仍能恢复，故意让恢复超时仍在约 2 秒时失败。未修改生产超时或重试策略。
- 使用本机回环服务在两轮 BTW 中发送同一张 1,556,103 字节的 PNG，两轮读回的字节都与原图一致。第二轮请求同时包含历史图片与新图片，普通会话正文没有图片字节。另将中文、补充平面字符、组合重音和表情放在 512 KiB 分片边界附近，按不同长度拆分传输。15 次重组后正文、字节长度和前后两条回执的顺序全部一致。拒绝越界采样值后，原会话仍可读取。重复提交相同的目标任务没有新增模型请求。
- Electron 全流程 30 项、带图与目标专项 15 项、工作台输入专项 11 项通过。全流程确认干净工作树按退出策略移除，四个驻留进程正常退出。输入框实测了三种只读指令、三种错误草稿、带图内联 BTW、首个输出前按 Esc 取回大图、保留后续输入和移除目标指令前缀。各组有重叠。
- 中英文界面的命令和面板操作各通过 22 项，命令与交接专项通过 16 项，主任务及旁路回环联调通过 15 项，年度回顾与媒体专项通过 9 项。测试使用临时目录和本机模型替身，没有调用付费云端模型。应用启动时可正常刷新公开模型目录。
- 在预览与真实未连接模式下，同一 Live 面板完成 `zh → en → zh` 切换。预览保留所选音色 `haetsal` 和待确认状态，未连接时采集入口保持禁用。真实 Electron 工作台也在同一挂载实例中切换界面语言，草稿文字和已选图片保持不变。该组 10 项检查还确认，在 `alpha.md` 排第一时，`/local notes.md` 直接打开第二项的正文，期间没有模型请求。
- 已在本机验证网关的版本门槛、连接接管和权限撤销。`19.5.0-studio.39` 和本次签名产物通过，`19.4.3-studio.50`、`19.5.0-studio.38`、无 Studio 标识和只有修订号的版本被拒绝。
- 未验证真实服务商的计费或回落，未接入物理麦克风、系统音频、SSH 或 WSL。未在 macOS、Linux 或 Windows ARM64 上执行验收。没有发布、推送标签或改动已安装的应用。

### 桌面边界

96 个上游主命令中有 88 个可用入口。`/collab`、`/join`、`/leave` 和 `/cleanse` 仍没有等价桌面工作流。`/exit`、`/quit`、`/restart` 和 `/record` 属于 CLI 进程管理或终端录制，Studio 未开放直接透传。年度回顾仍需手动打开。显式回退沿用 Studio 的撤销策略，保留原分支可用非破坏性分叉。

## 首轮补齐结果

原审查确认的 11 项差距已逐项处理。下表说明当前行为，后文保留初次审查的复现步骤，便于在升级时再次核对。使用方式见[迁移说明](../migrations/omp-19.8.2.md)。

| 场景 | 修复后的行为 | 回归示例 |
|---|---|---|
| 控制参数 | [输入框分发](../../apps/renderer/src/composer/commands.ts)区分 `/fast ultra`、`/prewalk off`、重启、目标模型和普通任务。控制参数不生成用户回合。 | [控制指令与带图任务](../../apps/renderer/src/composer/command-manifest.test.ts) |
| 实际速度 | [运行时速度](../../omp-patch/overlay/packages/coding-agent/src/studio/services/session-speed.ts)分别计算偏好和实际服务。只支持优先服务的模型显示 Fast，切回支持的模型可恢复 Ultrafast。 | [优先档回落](../../omp-patch/overlay/packages/coding-agent/test/studio-session-options.test.ts) |
| 命令参数 | [清单](../../omp-patch/overlay/packages/coding-agent/src/studio/services/command-manifest-service.ts)保留无提示文本的原生参数声明。检验覆盖速度、上下文、技能、导出、任务、用量、更新记录等命令。 | [无参数提示的原生命令](../../apps/renderer/src/composer/command-manifest.test.ts) |
| 富文本与附件 | 自定义改写和文件命令保留图片、原子引用、模型选择与排队方式。上游内置 `/annotate code-review` 使用 [Studio 标注](../../apps/renderer/src/annotations/annotationCommand.ts)，图片与评审重点留在输入框，整理的反馈插入同一草稿。 | [改写与图片顺序](../../omp-patch/overlay/packages/coding-agent/test/studio-command-manifest-service.test.ts) |
| Ask 附注 | [选择题](../../apps/renderer/src/deck/FormFields.tsx)可保留、检查和移除未选项附注。提交时正文答案与 `unchosen` 附注分别传递，旧 Runtime 保持原语义。 | [选项与附图](../../omp-patch/overlay/packages/coding-agent/test/studio-interaction-port.test.ts) |
| 待压缩 | [会话托盘](../../apps/renderer/src/composer/SessionNotices.tsx)展示冷恢复或切换模型后的压缩方法、原因、阈值和可用的目标大小。跳过只针对当时的分支和模型。 | [切换分支后拒绝旧操作](../../omp-patch/overlay/packages/coding-agent/test/studio-runtime-queue.test.ts) |
| Live | 在线和归档共用[只读投影](../../packages/studio-protocol/src/contracts/transcript-projection.ts)，展示讲话人、转写和已报告用量。语音面板可读取当前分支最近一次通话的摘要。 | [归档分页](../../packages/studio-host/test/session-archive-reader.test.ts) |
| BTW | [话题操作](../../apps/renderer/src/btw/BtwConversationActions.tsx)支持复制完整问答和确认转交。重复确认不重复发送，发送前失败可重试。追加追问后旧确认失效。 | [整段确认与去重](../../omp-patch/overlay/packages/coding-agent/test/studio-btw-service.test.ts) |
| 预设 | 恢复、分叉、回退后的会话提示和[预设页](../../apps/renderer/src/models/ModelPresetsPane.tsx)列出未写回的角色与默认推理档位。空分支也继承生效的预设。 | [未保存的角色与切换语言](../../apps/renderer/src/composer/SessionNotices.test.tsx) |
| 套餐上限 | [Runtime](../../omp-patch/overlay/packages/coding-agent/src/studio/services/provider-limits.ts)从原生目录读取上限，拒绝超出套餐的设置。清除个人限制后仍显示套餐限制。 | [清空个人限制](../../omp-patch/overlay/packages/coding-agent/test/studio-gui-settings.test.ts) |
| Judge 统计 | [模型目录生成器](../../scripts/model-catalog.mjs)同时生成评判 API 清单，Host 统计纳入 `stencil-systemone`。 | [明细与汇总](../../packages/host-client-api/test/omp-usage-adapter.test.ts) |

### 附加适配与保留差异

- 输入框 Esc 可在首个输出前取回问题和图片，保留随后键入的草稿。停止按钮仍保留已发送的问题。原有显式回退与撤销策略不变。
- 对照同一份上游清单，96 个原生命令中有 88 个具备可用入口。六个已有桌面功能补了快捷入口。`/live` 只打开控制页。`/git`、`/skills` 打开相应的面板，具体操作在面板内完成。`/hub` 打开 Agent Hub。`/copy` 和 `/open` 以当前已加载的公开对话内容为范围。
- `/annotate session` 和 `/copy` 共用[对话选择器](../../apps/renderer/src/conversation/ConversationPicker.tsx)。选取内容去标注不会写入剪贴板。`/annotate` 可识别成对的单引号和双引号。
- 技能列表只在旧 Host 缺少文件标识时用名称和作用域匹配唯一记录。同名但文件标识不同的技能单独显示，未匹配的 Runtime 记录只读。
- 相邻、尚未结束的等待轮询合并计数，时长数据完整时显示合计。独立的后台输出通知仍可阅读。文件移动保留来源和目标路径，行内提交哈希附带图标。关闭回复用量后隐藏明细编辑器。
- 设置目录增加两项，共 580 项。年度回顾仍从首页或 `/wrapped` 进入。实时协作、项目清理、终端录制与 CLI 进程控制仍未开放，详见下方“初次审查”的分类。

### 首轮补齐时的验证（`9bf2de1b`）

- 该次未发布构建的补丁摘要为 `sha256:0805f21107372e01cfdaa691ce47a062084efeb00db294d3007b349d4ab5623f`。`runtime:verify-source`、`protocol:sync:check` 和 `models:catalog:check` 核对了固定提交、84 个协议文件的 1,075 个声明和 6,639 个模型条目。
- `npm run omp:verify:patches` 从干净子模块重放 485 个 Studio 文件和四组接缝。1,765 项通过、6 项跳过、0 项失败，15 条 lint 警告与初次审查一致。格式检查、原生冒烟和子模块还原通过。
- 应用补丁后，`npm run check -- --production` 通过架构、类型、核心测试和四类生产产物构建。`npm run check -- --only packages --all` 通过全部非渲染包的测试，包括托管浏览器中继。该中继依赖 Studio 接缝提供的 `/managed` 端点。
- `npm run check -- --only renderer --all` 通过全部 436 个渲染测试文件。预览凭据和偏好设置测试等待异步数据加载完成后检查控件。`npm run test:tooling` 通过 177 项，Windows 跳过 1 项 Linux AppImage 测试。
- Windows x64 Runtime 使用隔离目录和临时测试密钥进行构建、安装和身份核对。Electron 全流程 30 项、命令与交接专项 16 项、回环集成 15 项、年度回顾与媒体专项 9 项通过。最终生产包在中文和英文窗口中各通过 22 项输入框与面板交互检查。各组有重叠。分别验证了带图片的自定义命令和文件命令、压缩取消后仍使用新模型、BTW 两轮转交防重复、套餐上限拦截、Esc 取回原问题并保留后续输入、带图控制指令保留草稿且不调用模型、选择回复标注后剪贴板不变、11 张年度卡片和两段 GIF 读取。
- 打开 Git 侧栏后，将窗口从 `1024 × 684` 调至 `1570 × 844`，再调回原尺寸。中英文的面板实宽均为 `360 → 480 → 360` 像素，偏好始终为 `480` 像素。发送按钮保持在输入框内，错误提示可读，文字与附图保留。组件测试在同一挂载实例中检查了 `zh → en → zh` 的标注意见、内容选择、BTW 操作和会话提示。
- 以合成数据和本机回环服务测试。未接入付费云端模型、物理麦克风或系统音频，未实测 macOS、Linux、Windows ARM64、SSH、WSL 及真实服务商回落。未发布或替换用户的安装版本。

## 初次审查

以下记录对应修复前的 `30b853db`。本地链接指向当前实现，可用上述提交复查原始代码。`/prewalk off` 与 `/fast ultra` 均会把控制参数当作新消息，是当时优先级最高的问题。

### 审查口径

从 Studio `v0.2.19` 固定的 [OMP v19.5.0](https://github.com/can1357/oh-my-pi/releases/tag/v19.5.0) 到 [v19.8.2](https://github.com/can1357/oh-my-pi/releases/tag/v19.8.2)（`e3b95344b3f24c7bbe42c9e482b05419cd337a00`）。以 Studio `5b82bc30` 的功能代码为准，核对上游 Git 差异、[编码代理变更记录](https://github.com/can1357/oh-my-pi/blob/v19.8.2/packages/coding-agent/CHANGELOG.md#L5-L382)、原生实现、Bridge 和 Renderer 入口。下方“复现”指本地实际执行，“代码核对”指沿调用链确认，二者分开记录。

- 8 个版本、14 个包共有 484 条变更记录，含 114 条新增。一个功能可能分布在多个包，条目数不能换算为功能覆盖率。下文也列出升级前已存在的差距。
- 将实际 `commands.getManifest` 与原生内置命令表、主会话输入框的 `composerSlashCatalog` 对照。96 个原生命令中，82 个有可用入口，14 个被禁用。此处只统计命令入口，未计入 Studio 私有命令、项目动态命令或扩展。切换到子代理视图后，Studio 的 31 个命令名与上游完全一致。
- 对比真实 `settings.registry.read` 和预览元数据，578 个 ID 及顺序一致。相对旧版新增 17 项、移除 2 项。对本次新增的设置另行抽查了运行时和界面中的效果。

### 优先处理命令分发和服务档位

#### 1. 控制参数可能被当作提示词发送 · 复现

用真实清单构造已连接的项目会话命令目录，向 [planComposerSend](../../apps/renderer/src/composer/commands.ts#L1064) 传入纯文本草稿，再解析各步骤。以下只检查发送计划，未将这些命令交给付费模型。

| 输入 | 上游行为 | Studio 生成的计划 |
|---|---|---|
| `/fast ultra` | 选择 Ultrafast，必要时回落 Fast | `session.fast.set({enabled:true})`，随后发送 `ultra` |
| `/prewalk off` | 取消本会话的交接 | `session.prewalk.arm`，随后发送 `off` |
| `/prewalk restart` | 重新准备交接 | `session.prewalk.arm`，随后发送 `restart` |
| `/prewalk qa-loopback/qa-small` | 指定交接目标 | 准备默认交接，随后把目标选择器作为正文 |

[上游速度控制](https://github.com/can1357/oh-my-pi/blob/v19.8.2/packages/coding-agent/src/slash-commands/builtin-modes.ts#L166-L211) 和 [Prewalk](https://github.com/can1357/oh-my-pi/blob/v19.8.2/packages/coding-agent/src/slash-commands/builtin-modes.ts#L651-L683) 在 `v19.5.0` 已支持这些控制形式。[模式参数识别](../../apps/renderer/src/composer/commands.ts#L973) 只处理部分动词，[发送流程](../../apps/renderer/src/workbench/WorkbenchCanvas.tsx#L2079) 在前置操作成功后继续提交剩余文本。

建议由命令描述明确区分控制参数与正文，调用现有类型化操作或 `operator.invoke`。回归测试应断言控制命令不产生用户消息、不发模型请求，带任务正文的模式仍可正常发送。

#### 2. Ultrafast 回落后的有效档位不一致 · 复现

按[上游用例](https://github.com/can1357/oh-my-pi/blob/v19.8.2/packages/coding-agent/test/fast-mode-scope.test.ts#L290-L305) 构造只声明 `priority` 的 GPT-6.3 Astra 会话，使用内存凭据，不发请求。开启 Ultrafast 后，原生 `effectiveServiceTier` 为 `priority`。Studio 的 [session.tier.get](../../omp-patch/overlay/packages/coding-agent/src/studio/services/session-gui-service.ts#L14) 返回 `effective=standard`，[session.speed.get](../../omp-patch/overlay/packages/coding-agent/src/studio/services/session-speed.ts#L22) 返回 `selected=ultrafast`、`effectiveTier=priority`，候选列表却没有 Ultrafast。[工具栏](../../apps/renderer/src/composer/ComposerSpeedControl.tsx#L225) 取 `selected` 展示。

建议两条读路径都采用 Runtime 的实际档位，分开显示偏好和当前生效值。验收应覆盖回落、切回支持 Ultrafast 的模型和不允许回落的 Stencil 模型。

### 尚未接全的桌面功能

| 场景 | 实测或代码证据 | 建议验收 |
|---|---|---|
| 命令带参数 | **复现**。`/ultrafast on`、`/slow on`、`/skillful status`、`/extended-context off`、`/dump anon`、`/jobs full`、`/usage show`、`/changelog last 3` 都在发送前被拒。无参命令有入口。[清单](../../omp-patch/overlay/packages/coding-agent/src/studio/services/command-manifest-service.ts#L388) 只从 `inlineHint` 推断参数结构，[输入框](../../apps/renderer/src/composer/slashDraft.ts#L39) 据此拒绝没有提示的参数。这是既有缺口。 | 清单保留原生 `allowArgs`，提示文本单独处理。动态与静态目录共用语义，Runtime 负责参数校验。逐项验证参数原样到达对应处理器。 |
| 带附件的动态命令 | **复现**。带图片的 `/review`、`/annotate code-review` 会被[输入框](../../apps/renderer/src/composer/commands.ts#L1133) 拦截，带图片的 `/btw` 可以执行。上游 [19.7.1](https://github.com/can1357/oh-my-pi/releases/tag/v19.7.1) 在命令改写后保留富文本。[动态分发](../../omp-patch/overlay/packages/coding-agent/src/studio/services/command-manifest-service.ts#L303) 目前只给文件命令和模板传文本参数。 | 让能改写提示的命令沿用原生富文本和附件身份。覆盖自定义命令、文件命令、模板、排队与引导消息。纯控制命令仍应拒绝无意义的附件。 |
| Ask 未选项附注 | **复现**。选择 A 写两行附注，改选 B 并写附注，提交只有 B 的备注。上游 [表单模型](https://github.com/can1357/oh-my-pi/blob/v19.8.2/packages/coding-agent/src/ui/forms/html-form/model.ts#L720-L741) 用 `unchosen: true` 区分。Studio [显示](../../apps/renderer/src/deck/FormFields.tsx#L208)、[组装](../../apps/renderer/src/deck/FormSession.ts#L246)、[契约](../../packages/studio-protocol/src/contracts/forms.ts#L18) 和 [Runtime](../../omp-patch/overlay/packages/coding-agent/src/studio/services/interaction-port.ts#L289) 仍要求选中。[原测试](../../apps/renderer/src/deck/FormSession.test.ts#L66) 固定了旧语义。 | 未选项的附注须可见、可删并显式标为未选。仅 B 出现在答案中，A、B 的多行附注与图片归属保持正确。避免自动发送用户看不见的旧草稿。 |
| 模型切换与冷恢复的待压缩提示 | **代码核对及回环测试**。上游 [待压缩查询和取消](https://github.com/can1357/oh-my-pi/blob/v19.8.2/packages/coding-agent/src/session/session-maintenance.ts#L3600-L3611) 没有接入 Studio。大窗口切换到小窗口能立即完成，实测队列为空、`compactionSpeculation=idle`。这两个字段无法描述下轮的待压缩方法、原因或目标。现有[手动压缩和交接队列](../../apps/renderer/src/composer/RuntimeQueueBar.tsx#L301) 另有取消语义。 | 在下一次发送前显示原生 `getPendingColdCompaction()` 的结果。取消走 `cancelPendingColdCompaction()`，不撤销模型切换、不停止其他工作。 |
| Live 历史和计费时长 | **复现**。两条普通消息之间插入两条 `live-transcript` 和含 64 秒用量的 `live-call` 记录。上游以 `transcript`、`includeLiveTranscript` 重放出四条消息。Studio [在线投影](../../omp-patch/overlay/packages/coding-agent/src/studio/services/session-transcript-service.ts#L242) 和 [归档](../../packages/studio-host/src/session-archive-reader.ts#L1781) 都只返回两条普通消息。原生[通话时长和估算](https://github.com/can1357/oh-my-pi/blob/v19.8.2/packages/coding-agent/src/live/controller.ts#L544-L556) 也未进入 [Live 面板状态](../../packages/studio-protocol/src/contracts/live-audio.ts#L1)。 | 在会话恢复和归档中显示讲话人、转写和可用的计费时长。沿用原生只读语义，不把语音文本变成新提示词或可重试回合。 |
| BTW 整段转交和复制 | **代码核对**。上游 [Steer with this](https://github.com/can1357/oh-my-pi/blob/v19.8.2/packages/coding-agent/src/modes/controllers/btw-controller.ts#L763-L805) 能把普通多轮问答整段交给主会话。[Studio](../../apps/renderer/src/btw/useBtwSession.ts#L520) 可追问、复制当前回答或转交模型明确提供的 `<inject>` 内容，缺少整段话题的主动转交和复制。自动 Aside 回送已经可用。 | 两轮普通问答、无注入标记时可复制全段，用户确认后只转交一次。失败可重试，不与自动回送重复。 |
| 预设的未保存修改 | **代码核对**。上游 [unsavedModelPresetWarning](https://github.com/can1357/oh-my-pi/blob/v19.8.2/packages/coding-agent/src/config/model-presets.ts#L427-L437) 用于恢复、分叉、回退。Studio [预设清单](../../omp-patch/overlay/packages/coding-agent/src/studio/services/session-options-service.ts#L124) 只展示已保存定义、激活项和可否停用。切换时有通用确认，三个路径缺针对当前未保存编辑的提示。 | 区分仅会话内生效与已保存的角色和思考档位。恢复、分叉、回退时可知哪些修改尚未写回预设，未编辑时不提示。 |
| 套餐并发限制 | **复现**。`coralbricks-subscription` 的原生套餐上限为 1。在隔离会话中设置 3，`runtime.settings.set` 返回 `effectiveValue=3`，再次读取仍为 3。清空时[表单](../../apps/renderer/src/models/config/ProviderLimitField.tsx#L79) 会写“不限”。[真正请求层](https://github.com/can1357/oh-my-pi/blob/v19.8.2/packages/ai/src/stream.ts#L191-L202) 仍取设置和套餐的较小值。 | 由 Runtime 返回套餐值与实际限制，表单如实显示。清空仅移除个人限制，超限输入提供明确反馈。 |
| Stencil 评判模型统计 | **复现**。按[原生目录](https://github.com/can1357/oh-my-pi/blob/v19.8.2/packages/catalog/src/types.ts#L74-L83) 的八种 Judge API，各向隔离统计库写入一条 100 token 的记录。`usage.get` 汇总为 8 次、800 tokens，但 `decisionModels` 仅 7 条，[Host 列表](../../packages/host-client-api/src/omp-usage-adapter.ts#L280) 漏掉 `stencil-systemone`。[运行中会话统计](../../omp-patch/overlay/packages/coding-agent/src/studio/session-telemetry.ts#L181) 已用原生判断。 | 让离线明细与会话统计共用从上游生成的 API 分类。八条明细应与汇总一致，避免维护第二份手写名单。 |

### 需要单独定夺的体验差异

- **首个输出前撤回**。用本地模型保持请求未输出，执行 `core.abort` 后，消息数从 2 变为 3。新问题留在历史中，未收到回答，待恢复队列为空。[上游 Esc](https://github.com/can1357/oh-my-pi/blob/v19.8.2/packages/coding-agent/src/modes/interactive-mode.ts#L3810-L3848) 可以撤回并还原草稿。[Studio 停止](../../apps/renderer/src/workbench/WorkbenchCanvas.tsx#L2805) 保留已派发消息。若提供撤回，需分别处理已经出现思考、工具调用、图片，以及用户已经开始写新草稿的情况。
- **回退和分支**。上游 [19.7.0](https://github.com/can1357/oh-my-pi/releases/tag/v19.7.0) 将旧路径保留在树中。Studio 的[显式回退](../../omp-patch/overlay/packages/coding-agent/src/studio/services/rewind-service.ts#L247) 会移除当前路径的后续轮次并保留撤销记录，另有非破坏性分叉和可选的工作区恢复。切换策略会改变历史保留方式，应独立评估。
- **界面细节**。上游 [行内提交哈希](https://github.com/can1357/oh-my-pi/blob/v19.8.2/packages/tui/src/text/markdown/inline.ts#L90-L98) 在 [Studio](../../apps/renderer/src/content/inline/InlineCodeView.tsx#L14) 仍按普通行内代码处理。上游[连续等待卡片](https://github.com/can1357/oh-my-pi/blob/v19.8.2/packages/coding-agent/src/ui/tools/wait.tsx#L20-L26) 未见等价的跨调用合计。[会话变更清单](../../apps/renderer/src/conversation/sessionDiff.ts#L87) 把移动归为更新。上游关闭用量显示时会隐藏明细选项，[Studio 设置行](../../apps/renderer/src/settings/registry/SettingsRegistryPane.tsx#L145) 未按此开关过滤。以上为代码核对。
- **年度回顾**。首页和 `/wrapped [year]` 可打开回顾。未接入上游[每年 12 月 1 日至次年 1 月 15 日仅主动提示一次](https://github.com/can1357/oh-my-pi/blob/v19.8.2/packages/coding-agent/src/wrapped/offer.ts#L13-L67)的启动行为。主动弹出涉及桌面打扰策略。
- **只在配置文件中提供的控制项**。上游注册了 `mnemopi.denseMinCosine` 和 `providers.antigravity-cli.conversationSweep`，两端都未提供图形设置入口。可考虑在记忆页解释向量阈值，在 Antigravity 设置中说明空闲会话清理。`wait.watchdog` 在该标签只见于 [19.6.1 变更记录](https://github.com/can1357/oh-my-pi/blob/v19.8.2/packages/coding-agent/CHANGELOG.md#L228)，未找到对应设置或实现，暂不添加空开关。

#### 14 个禁用的主输入框命令

| 类别 | 命令 | 判断 |
|---|---|---|
| 桌面有其他入口 | `/live`、`/git`、`/hub`、`/skills`、`/copy`、`/open` | 分别有实时语音、Git、Agent Hub、Skills、消息复制和链接打开操作。命令快捷入口未对齐，例如输入 `/live` 仍提示需要终端。 |
| 既有功能差距 | `/collab`、`/join`、`/leave`、`/cleanse` | 实时协作的创建、加入与离开以及专用项目诊断清理流程，未见等价桌面入口。分享链接无法代替实时协作。 |
| 进程和终端行为 | `/exit`、`/quit`、`/restart`、`/record` | 涉及 CLI 生命周期或终端会话录制。桌面有独立窗口和进程管理，不建议直接透传。 |

另外，`/setup`、`/fork`、`/plugins`、`/marketplace` 按桌面面板处理，无参可以打开，输入框不接受上游所有参数。`/fork pane` 一类复用终端窗格的行为只适用于对应宿主。

### 已接入或随 Runtime 继承的变化

| 上游版本 | 条目 | 主要核对结果 |
|---|---:|---|
| [19.5.1](https://github.com/can1357/oh-my-pi/releases/tag/v19.5.1) | 66 | 原生 Git 资源读取、Eval 取消、按凭据限流及 Snapcompact 由 Runtime 执行。`omp -p --output-schema` 属于无界面调用。 |
| [19.6.0](https://github.com/can1357/oh-my-pi/releases/tag/v19.6.0) | 104 | Precise 模式、`persistent`、`git://show`、代理兼容选项和回复用量已接入。档位回落与待压缩提示见上。 |
| [19.6.1](https://github.com/can1357/oh-my-pi/releases/tag/v19.6.1) | 39 | 可保存和停用模型预设，角色恢复。Markdown 指令和扩展分页选择已接入。移除 `out.enabled`，旧记录仍能读取。 |
| [19.7.0](https://github.com/can1357/oh-my-pi/releases/tag/v19.7.0) | 140 | 客户端设备选择、WebRTC 音频处理、对话框文件补全、粘贴编辑、图片标注已接入。Computer 工具的窗口采样、画布、光标和系统声音走原生权限及执行路径。移除 `provider.appendOnlyContext`。 |
| [19.7.1](https://github.com/can1357/oh-my-pi/releases/tag/v19.7.1) | 59 | `/reload tree keep`、`/refresh keep`、MiMo TTS、年度回顾已接入。嵌套审批保留调用标识。后台任务 `wake: "all"` 由 Runtime 处理。 |
| [19.8.0](https://github.com/can1357/oh-my-pi/releases/tag/v19.8.0) | 30 | 会话音频附件、回顾 GIF 和增量传输设置已接入。Stencil 搜索和增量请求走原生提供商逻辑。 |
| [19.8.1](https://github.com/can1357/oh-my-pi/releases/tag/v19.8.1) | 28 | 模型目录同步套餐内价格信息，原生预测引擎关闭和搜索路由修正随 Runtime 生效。 |
| [19.8.2](https://github.com/can1357/oh-my-pi/releases/tag/v19.8.2) | 18 | Aside 和 BTW 只读查证、消息来源、Live 服务选择、`tools.textToolCalls` 与 `mcp.namespaceThreshold` 已接入。工具调用恢复、MCP 命名空间和 Spotlight 授权探测由上游实现。 |

### 初次审查的版本与验证记录

- 首次对外发布前将开发修订重置为 `studio.1`。[版本清单](../../omp-patch/patches/series.json) 与 [Runtime 握手](../../omp-patch/overlay/packages/coding-agent/src/studio/bridge-server.ts) 一致。补丁内容摘要保持 `sha256:19940113c70ee9f6cfc9e2673f4381b2ccade24cdbc541dfdd7eff2569a1f839`。桌面版本、锁文件、上游固定提交及四份接缝未变。
- 用[安装器的版本比较函数](../../apps/desktop/src/runtime-install.ts#L83)确认，`19.8.2-studio.1` 高于已发布桌面版内置的 `19.5.0-studio.39`，低于本地旧开发构建。若同一配置已安装更高的开发修订，安装器不会自动降级。本轮使用独立数据目录和测试签名密钥，没有替换已安装版本或发布工件。
- `npm run omp:build:host -- --skip-build` 的 Windows x64 冒烟、身份探测、清单签名和 SHA-256 校验通过。`npm run check -- --production` 通过。`npm run test:tooling` 通过 177 项，Windows 跳过 1 项 Linux AppImage 测试。
- `npm run omp:verify:patches` 从干净子模块重放 482 个 Studio 文件和四组接缝，合计 1,753 项通过、6 项跳过、0 失败，15 条 lint 警告与调整版本前相同。冒烟测试通过，结束后子模块已还原。`runtime:verify-source`、`protocol:sync:check` 和 `models:catalog:check` 分别确认了固定提交、84 个协议文件的 1,067 个声明与 6,639 个模型条目。
- `node scripts/full-gui-e2e.mjs` 使用本地签名产物，原脚本重跑通过 30 项，含真实和预览各 8 个页面、会话归档、工作树、附件与交互表单。首次运行在模型配置页截图超过 20 秒，未改超时或放宽断言。另用隔离 Electron 会话完成 15 项回环集成检查和 9 项专项检查，其中合成记录生成 11 张年度卡片，分两段读取 GIF。各组有重复场景。
- 原生 `agent-session-remote-compaction-switch.test.ts` 与 `idle-compaction-prefix-routing.test.ts` 合计通过 19 项。另以合成数据对照表单提交、命令分发、语音重放、限流与统计。未使用真实云端计费、麦克风或系统声音录制。未实测 macOS、Linux、Windows ARM64、WSL、SSH、物理输入法及真实服务商回落。

构建、隔离运行和补丁回放入口见[迁移与开发说明](../migrations/omp-19.8.2.md)。
