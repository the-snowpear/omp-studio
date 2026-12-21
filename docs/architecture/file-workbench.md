# 文件工作台架构与验收记录

本页记录 [v1.1 方案](../../doc/file-workbench-architecture-plan.md) 中 M0–M3 的首轮实现。使用方式见[文件查看器](../file-viewer.md)、[文件浏览器](../file-browser.md)和 [Git 工作台](../git-workbench.md)。本页区分已经接入的实现、离线验证和仍需实机验证的路径。

## 从 #129 到文件窗口

[#129](https://github.com/the-snowpear/omp-studio/issues/129) 暴露了语法入口之间的不一致。语言包已经存在，旧编辑器仍需命中自己的分支才能加载它。对话中能被 Shiki 着色，也不能推断编辑器有相应的 CodeMirror 扩展。

| 问题 | 负责模块 | 决策 |
| --- | --- | --- |
| 能否识别这个路径和位置 | [references](../../apps/renderer/src/files/references.ts) | 显式链接和行内自动探测保留不同的信任范围。行列从 1 开始，列按 UTF-16 代码单元计算。保留终点和 Markdown 锚点 |
| 应打开哪种查看器 | [formats](../../apps/renderer/src/files/formats.ts) | 文件格式决定编辑和专用预览能力。手选语言不会改变读写权限或解码方式 |
| 用什么语言阅读这份源码 | [catalog](../../apps/renderer/src/languages/catalog.ts) 与 [resolve](../../apps/renderer/src/languages/resolve.ts) | 临时选择优先，依次考虑项目文件名、最长后缀、内置文件名和后缀。首行解释器只在未知或兼容的候选间补充判断。仍有歧义时等用户选择 |
| 编辑时能否提供高亮 | [editorSyntax](../../apps/renderer/src/languages/editorSyntax.ts) 与 [FileTextEditor](../../apps/renderer/src/files/FileTextEditor.tsx) | 动态加载 CodeMirror 扩展，用 Compartment 更新现有编辑器。失败可重试，过期结果丢弃。超过 4 × 1,024² 个代码单元时保留普通编辑 |
| 只有 Shiki 怎么办 | [HighlightedSource](../../apps/renderer/src/files/HighlightedSource.tsx) | 显式打开只读着色，使用当前草稿。复用 Worker 和 96 × 1,024 个代码单元的预算。失败或超限时显示原文 |

[生成器](../../apps/renderer/scripts/generate-file-languages.mjs) 从锁定的 `@codemirror/language-data` 提取 143 条语言描述，已逐项核对名称、别名、扩展名和文件名模式。更新依赖时运行 `node apps/renderer/scripts/generate-file-languages.mjs`，随后运行 [语言测试](../../apps/renderer/src/languages/resolve.test.ts)。目录保留别名、文件名模式和冲突候选。文件树、批注、会话资源、工具和代码围栏可以共用语言信息，同时维持各自的路径探测规则。

[计划源码编辑器](../../apps/renderer/src/deck/PlanSourceEditor.tsx) 的内容固定为 Markdown。它按语言 ID 取得同一套内置扩展，不会被项目后缀规则改写。语法加载失败时仍能编辑计划。

[项目关联](../../apps/renderer/src/languages/associations.tsx) 用 `omp.file-viewer.associations.v1.` 前缀，按安装、目标和工作区隔离。写入本地存储失败时降为内存规则。演示使用独立内存域，项目外文件和缺少可靠安装身份的连接只接受临时选择。

## 文档所有权和写入

1. [FileDockInstances](../../apps/renderer/src/files/FileDockInstances.tsx) 管窗口和目标解析。[documentStore](../../apps/renderer/src/files/documentStore.ts) 按真实或演示、目标、工作区、来源、文件 ID 和安装绑定复用文档。窗口记录还包含面板 ID。同名路径本身不足以证明是同一个文件。
2. [fileConnection](../../apps/renderer/src/files/fileConnection.ts) 分开跟踪持久安装和当前连接。桌面本机使用本地配置域，SSH / WSL 从目标握手取得安装 ID，Web 服务端在自己的状态目录持有 ID。旧端缺少 ID 时只认本次连接。连接重置后撤销旧读，冻结写入，重新核对安装与文件身份。旧布局新增字段均可缺省。
3. [FileDocument](../../apps/renderer/src/files/fileDocuments.ts) 只发布一套快照。[documentReducer](../../apps/renderer/src/files/documentReducer.ts) 接受事件并返回状态及待执行操作。[documentEffects](../../apps/renderer/src/files/documentEffects.ts) 负责获取连接、发请求和送回结果。拿到连接后先检查请求仍归当前文档所有，再绑定连接。读取可取消，已提交写入必须有结果或进入核对状态。
4. [editorBinding](../../apps/renderer/src/files/editorBinding.ts) 通过不可变 Text 和 ChangeSet 同步视图。镜像事务映射光标与历史，不进入接收方的撤销栈。切换预览时只保留编辑状态，卸下 DOM 扩展。无法安全应用的输入保留为待核对副本。Markdown 可见时才按需生成正文，输入期间合并更新。

生产编辑通过带修订号的 `ChangeSet` 更新文档。没有挂载编辑器的测试可用[测试辅助](../../apps/renderer/src/test/fileDraft.ts)构造整篇替换，仍经过同一个修订检查。

### 同一文档在不同语言的窗口中显示错误

[错误分类](../../apps/renderer/src/files/fileFailure.ts) 保留 Host 原始诊断或记录错误种类。各窗口渲染时才使用当前语言选择提示。切换语言无需重发文件读取、写入或回执核对。演示丢回执走同一条显示路径。已知超帧与写入结果未知仍由状态机分别处理。

### 一个覆盖请求如何失效

用户正编辑 v1，在窗口甲看到磁盘 v2。确认绑定甲的只读快照、观察代次和草稿修订。此后任何视图观察到 v3，或者用户输入再撤销，先前确认都会失效。获取客户端是异步操作，发出请求前还要再验证一次。即便 v3 没有通知客户端，写入仍携带 v2 的 `expectedVersion`，由 Host 核对。选择采用磁盘版本时也要重读核对。版本字符串只做相等判断，不能据此推导跨进程写入的原子性。

保存持有提交时的正文、格式和修订。完成后以实际写入的文本更新基线，后续输入继续留在草稿里。重复请求合并，只有明确请求的后续修订才可排队。回执丢失时回读并核对正文、编码和 BOM。正文有换行时还需核对 LF / CRLF，并排除混合换行。空文件和没有行尾换行的单行文件无法区分 LF 与 CRLF，核对通过后保留原换行偏好。不能确认就继续保护草稿。[关闭流程](../../apps/renderer/src/files/FileCloseDialog.tsx) 同时考虑草稿、在途写入、核对中写入与未同步输入。Web 使用浏览器离开提醒。草稿在内存中，强杀进程不保证恢复。

### 磁盘变化与传输

[协调器](../../apps/renderer/src/files/fileChangeCoordinator.ts) 按目标和根客户端维护一个队列，每队列最多 4 个并发检查。工具完成、Git 变化、写入回执、重新获焦和恢复可见只提供核对线索。精确命中优先，宽泛事件在 150 ms 窗口内合并。在途检查收到新提示后补查。安静文档每 15 秒兜底，编辑或比较时约 4 秒。最后一个视图隐藏后停止调度，普通读取取消，未确认的写入继续受保护。这些间隔受事件循环和网络耗时影响。

[远程分流](../../apps/desktop/src/remote/traffic.ts) 解开根查询、上下文查询和 `host.call` 三种信封。`workspace.file` 和 `fs.file` 下的 `readText`、`readChunk` 共用 bulk 槽，`inspect` 走 normal，控制请求保留通路。支持取消的本机 IPC、远端和 Web 读取沿用现有信号，旧端至少丢弃迟到结果。已发送写入不按普通读取取消。8 MiB 是文本编辑的字节上限，JSON 转义后的消息仍可能超过远程 16 MiB 帧限制。在编码阶段就超限的写入尚未发送。[远端 IPC](../../apps/desktop/src/remote/ipc.ts) 将错误转换为普通对象，保留 `INVALID_ARGUMENT` 和 `fileFrameTooLarge`。编辑器提示复制草稿，跳过全量回读。已发出但丢失回执的写入仍需核对。

## 区分审阅和提交

- [Git 读取](../../apps/renderer/src/git/patchReads.ts) 对同一客户端、路径、工作区、目标和版本的在途请求去重。[解析器](../../apps/renderer/src/git/parsePatch.ts) 按结果对象复用结构，供统一、并排、增删与行号标记使用。解析上限 50,000 行，界面每页 600 行。[Host](../../apps/desktop/src/git-service.ts) 对工作区和提交补丁使用相同的 2 MiB stdout 字节上限。stderr、超限、部分结果、未跟踪和二进制分别处理。
- [ReviewRows](../../apps/renderer/src/review/ReviewRows.tsx) 把两侧文本分开着色，复用轻量行组件。工作区、暂存区、历史提交和工具变更保持各自的事实来源。编辑输入不重新请求 Git。已知磁盘与草稿基线分离时，暂时隐藏可能错位的行号标记。
- [冲突比较](../../apps/renderer/src/files/FileConflict.tsx) 显示可编辑草稿和固定的只读磁盘快照。用户可复制需要的部分，再明确选择采用或覆盖。**A21 未开启按块采纳**。在隔离试验中，`@codemirror/merge` 6.13.0 将相邻两行归到同一块。磁盘只改了第一行，草稿只改了第二行，整块复制会丢掉第二行的修改。用共同基线能辨别相离、同点插入、删除与编辑相交或缺失基线，但不能据此证明交互合并对所有输入安全。该包未加入产品依赖，自动合并未启用。

## 进入对话的最后一步

[选区交接](../../apps/renderer/src/files/FileSelectionDialog.tsx) 捕获目标、正文修订和连续选区。`ChangeDesc.iterGaps` 验证整个范围未变，随后核对磁盘版本。只核对两个端点会漏掉中间的替换。选择引用位置时生成文件引用与磁盘行号。附上选区时交付可阅读的来源行和原文，来源仅含文件名和选区行号。

[Composer](../../apps/renderer/src/composer/fileContext.ts) 固定草稿和插入点，沿用现有粘贴检测和秘密通道。来源行与正文合计不超过 128 × 1,024 个 UTF-16 代码单元。检测完成后复核目标、插入点与选区。返回 `inserted`、`blocked`、`failed` 或 `cancelled`。失败不转为普通明文或文件上传。粘贴胶囊直接保留正文及受保护的原子，编辑或展开后更新来源说明。整个过程不调用文件保存或消息发送。

<a id="validation"></a>

## 验证范围

下表使用[方案 `13 的场景编号](../../doc/file-workbench-architecture-plan.md#acceptance)。本机环境为 Windows 11 家庭版 10.0.26300、Intel Core i9-13900HX、32 GB 内存。构建使用 Node 24.15.0，桌面测量使用 Electron 45.8.2。测试客户端和内存流能重放乱序和断线，不能证明真实远程网络已经通过验收。

| 场景 | 已观察到的行为与证据 | 暂未覆盖 |
| --- | --- | --- |
| A01–A04、A20 | [状态机与 Runner](../../apps/renderer/src/files/fileDocuments.test.ts) 重放观察、编辑、撤销和确认的 12 种有效顺序，另测双窗、迟到读取、重入、失联回读和待核对写入。[关闭测试](../../apps/renderer/src/files/FileCloseDialog.test.tsx) 覆盖关闭队列。Electron 中 v3 到达后仍显示 v2 且确认失效 | 真实 SSH 写入中途断网、安装更新时的系统级退出 |
| A05、A07、A17 | [文档](../../apps/renderer/src/files/fileDocuments.test.ts)、[Dock](../../apps/renderer/src/files/FileDockInstances.test.tsx) 和[关联测试](../../apps/renderer/src/languages/associations.test.ts) 覆盖不同来源、安装变化、旧端、存储失败。实际 Web 服务测试覆盖文件与中止路径 | 两台 Web 主机轮换、SSH 换机与 WSL 原生重连、实际撤销授权 |
| A06、A08、A14 | [目录与匹配](../../apps/renderer/src/languages/resolve.test.ts)、[链接](../../apps/renderer/src/files/fileLinks.test.tsx)、[工具位置](../../apps/renderer/src/conversation/ToolFileLinks.test.tsx) 和[编辑器](../../apps/renderer/src/files/FileTextEditor.test.tsx) 覆盖候选、语法加载、过期结果和编辑越过着色上限后的撤销恢复。演示在 `solve.m` 选择 Octave，在 `main.zig` 看到 Shiki 词元 | 没有对目录的每种语言逐一做实屏检查 |
| A09、A18 | 真实 CodeMirror 双视图检查多光标、重叠替换和独立撤销。离屏 Electron 通过 Chromium 输入事件组合“工作台”，把编辑器移动到同源子窗口再移回，核对根节点与两边的文本。演示和非演示组件测试覆盖同页中英切换 | 实体输入法、完整 Dock Pin 拖放、跨屏缩放、macOS / Linux 桌面与多浏览器界面 |
| A10、A11、A22 | [解析与展示](../../apps/renderer/src/git/GitPatch.test.tsx)、[行号](../../apps/renderer/src/files/gitMarks.test.ts) 和[真实 Git 进程](../../apps/desktop/test/git-service.test.ts) 检查子目录、元信息、二进制、部分结果。工作区和提交分别测 ASCII 与中文 L−1、L、L+1、L+2 字节及 stderr 溢出，L = 2 MiB | 跨多台旧 Host 的组合 |
| A12、A13、A24 | [选区](../../apps/renderer/src/files/FileTextEditor.test.tsx) 与[输入框](../../apps/renderer/src/composer/fileContext.test.tsx) 验证行号偏移、仅草稿新增、秘密检测、目标变更、恢复、复制、编辑和重发。本地调用锁定 Runtime 的 `richTextToLlmText`，输出保留来源、换行和前导空格。未向模型发送消息 | 真实第三方模型接收和远程秘密服务中断 |
| A15、A23 | [远端信封与排队](../../apps/desktop/test/remote-transport.test.ts)、[IPC 写入错误](../../apps/desktop/test/remote-ipc.test.ts)、[资源租约](../../apps/desktop/test/file-resources.test.ts)、[Web 文件](../../apps/desktop/test/shared-web.test.ts) 和文档消费者测试区分排队、已发取消、短读、超帧与迟到结果 | 旧版 preload 实物、真实 SSH 带宽竞争与实际最后一块到达时间 |
| A16、A19 | [查看器](../../apps/renderer/src/files/FilePane.test.tsx) 检查最小化、媒体位置和 PDF 租约。[调度测试](../../apps/renderer/src/files/fileChangeCoordinator.test.ts) 覆盖 10 个文件、100 次突发、在途补查和无事件变更。Electron 演示页校验真实 Canvas、SVG 预览和向右旋转。双窗口 20 轮重复挂载，每轮 100 次聚焦请求合并为一次，隐藏时无新请求，恢复时核对一次，关闭后无编辑器 DOM | Office 真实组件转换、全量预览器反复切换的内存峰值、远程连续写入 |
| A21 | 两行相邻修改可复现整块误覆盖，另测同点插入、缺失基线、大块和撤销。产品保留只读快照，无按块动作 | 交互合并未达到启用条件，未对 MergeView 做真实跨窗和输入法验收 |

### 检查与复现

在独立工作树准备锁定依赖、Runtime 覆盖层与对应平台原生模块。检查缓存和测试临时目录应放在工作树之外，以免临时测试仓库继承外层 Git 忽略规则。以下命令从仓库根目录运行。

```powershell
npm run check -- --production
npm run check -- --only desktop --suite git-service.test --suite remote-transport.test `
  --suite workspace-files.test --suite system-files.test --suite file-resources.test `
  --suite file-viewer-ipc.test --suite shared-web.test --suite security.test --suite preload.test
npm run check -- --only renderer --suite src/files/ --suite src/languages/ --suite src/fileBrowser/ `
  --suite src/composer/fileContext.test --suite src/composer/ChipComposer.test --suite src/git/GitPatch.test `
  --suite src/conversation/ToolFileLinks.test --suite src/conversation/grepHighlight.test --suite src/i18n/i18n.test `
  --suite src/capabilities/ResourcesWorkspace.test --suite src/capabilities/DisassemblerPane.test `
  --suite src/capabilities/DisassemblerResources.test --suite src/highlight/
```

[模拟冲突](../file-viewer.md#开发与发布)和实际编辑组件分别验证。文件、语言、Composer、资源、浏览器和本地化等专项 Vitest 检查共 30 个文件、336 个用例通过。jsdom 缺少 Canvas 实现，图片加载和旋转另用 Electron 检查。

最终代码的完整生产检查通过，用时 320.8 秒，包含协议镜像、架构约束、选择器与动效检查、类型、核心测试和四类打包。额外运行桌面文件、Git、远端、preload、安全与 Web 相关的 9 个已编译测试文件，124 项通过，Unix 文件名用例在 Windows 跳过。界面复查入口和模拟步骤见[演示说明](../file-viewer.md)。

<a id="measurements"></a>

## 生产构建对照

比较实施前 `9cc09c2d` 和代码提交 `0847d5fa`。两端使用不同的 Vite 生产构建，内存客户端提供固定文本，不读取个人文件。离屏 Electron 使用中文界面、浅色主题、1,200 × 720 窗口、60 Hz、禁用 GPU。下表时间单位为毫秒，箭头从实施前指向实施后。

- **热开** 在已加载的页面挂载单个 FilePane，等待 CodeMirror 正文节点及下一次动画回调。每组预热 5 次，随后统计 30 次。人工合成数据的字节数按 UTF-8 计算。
- **双窗同步** 同一文档挂两个真实编辑器，第一窗每次插入一个字符。每组预热 5 次，随后统计 200 次。计时从派发事务至两窗同步返回，另记下一次 `requestAnimationFrame`。输入期间不要求保存或生成 Markdown。该测量不含键盘硬件、系统合成和实际显示耗时。
- **分位数** 对单组数据排序，取向上取整的对应秩。所有组核对最终正文、第二窗光标、全文转换、整篇替换及增量期间的 Git 读取。

| 初始样本 | 单窗热开 p95 | 双窗同步 p50 | 双窗同步 p95 | 到下一帧 p95 |
| --- | ---: | ---: | ---: | ---: |
| 64 KiB 短行 ASCII | 34.0 → 34.3 | 2.4 → 1.2 | 3.7 → 1.8 | 18.4 → 17.8 |
| 1 MiB 短行 ASCII | 34.5 → 33.6 | 3.8 → 1.0 | 6.1 → 1.6 | 18.3 → 17.7 |
| 4 MiB 短行 ASCII | 33.9 → 34.0 | 14.6 → 1.0 | 25.7 → 1.6 | 28.6 → 18.0 |
| 7.5 MiB 短行 ASCII | 55.4 → 49.3 | 30.9 → 1.1 | 48.9 → 1.6 | 51.5 → 17.9 |
| 8 MiB 短行 ASCII | 53.3 → 50.4 | 25.2 → 1.2 | 48.0 → 1.8 | 49.6 → 18.1 |
| 1 MiB 中文 | 36.6 → 52.5 | 4.1 → 1.1 | 6.6 → 1.7 | 18.1 → 18.3 |
| 1 MiB 混合 Unicode | 36.6 → 35.3 | 4.7 → 1.2 | 7.8 → 2.0 | 18.3 → 18.0 |
| 1 MiB 高转义文本 | 50.5 → 52.0 | 4.0 → 1.2 | 6.8 → 2.0 | 18.2 → 18.0 |
| 256 KiB 单行 ASCII | 112.0 → 117.6 | 5.9 → 5.9 | 7.4 → 7.7 | 17.9 → 17.9 |

9 组均完成。每组 205 次编辑（含预热），基线记录 205 次全文字符串转换和 205 次整篇镜像，接收视图的原光标移到 0。新实现两项计数均为 0，光标等于原偏移加 205。两侧最终正文一致，编辑阶段 Git 查询均为 0。7.5 MiB 组中，等待下一帧超过 50 ms 的样本从 13/200 降至 0/200，最慢的样本从 106.9 ms 降至 19.0 ms。8 MiB 组从 10/200 降至 0/200。

**热开波动。** 首轮 1 MiB 中文热开 p95 增加 15.9 ms。交换版本和样本顺序后，每组再热开 60 次，中文为 54.0 → 33.9 ms，长单行为 108.7 → 80.4 ms，1 MiB 短行 ASCII 则为 33.8 → 51.1 ms。60 Hz 的动画回调按帧取样，调度和软渲染会影响结果。

### 交替热开复测

为减少前后顺序的影响，同时加载两个隔离测试窗口。每个样本预热 5 次后，各测 60 次。奇偶轮交换打开顺序。在渲染进程中观察第一行文字出现且布局宽度大于零的时刻，另记动画回调。单位为毫秒。此口径包括上一个文档的清理，不包含物理屏幕呈现。

| 样本 | 首行布局 p50 | 首行布局 p95 | 到动画回调 p95 |
| --- | ---: | ---: | ---: |
| 64 KiB 短行 ASCII | 7.3 → 7.4 | 10.3 → 10.0 | 33.4 → 33.0 |
| 1 MiB 短行 ASCII | 14.7 → 15.5 | 20.2 → 21.9 | 33.3 → 32.6 |
| 1 MiB 中文 | 15.9 → 14.8 | 22.7 → 23.7 | 32.8 → 33.3 |
| 1 MiB 高转义文本 | 20.0 → 21.4 | 28.0 → 32.1 | 32.9 → 38.0 |
| 7.5 MiB 短行 ASCII | 34.1 → 32.1 | 49.1 → 46.1 | 54.2 → 50.3 |
| 256 KiB 单行 ASCII | 29.8 → 30.0 | 46.5 → 47.9 | 112.6 → 115.9 |

1 MiB 高转义样本由引号、反斜杠、制表符和换行组成。60 次交替热开时首行布局 p95 增加 4.1 ms（14.6%），超过方案建议的 10%。再将两个 1 MiB 样本各做 200 次交替热开，交换窗口创建顺序和首个测量版本，高转义样本首行布局 p95 为 22.0 → 22.3 ms，短行 ASCII 为 40.6 → 39.1 ms。实测未显示稳定的打开提速或稳定的同幅退化。保留首次超出目标的样本，后续应在正常 GPU 和真实文件系统上复查。

**结论。** 大文件双窗输入时的同步开销明显降低，另一窗口的光标映射得到修复。启动包增加、热开尾部波动和超长单行仍值得关注。这里没有测量冷启动、真实磁盘或网络的端到端打开、操作系统到屏幕的实际输入延迟、复杂 Markdown 分栏和全部浏览器。

### 包体和远程调度

生产 manifest 只沿静态 imports 遍历，按每个 JavaScript 文件独立 gzip 后去重相加，不含 CSS、字体和延迟加载的语法。各行可能共享依赖，不能把几行直接相加。

| 静态依赖闭包 | 实施前 | 实施后 |
| --- | ---: | ---: |
| 桌面入口 | 1,490.1 KiB | 1,520.8 KiB |
| Web 入口 | 1,493.3 KiB | 1,524.1 KiB |
| FilePane | 1,846.5 KiB | 1,544.1 KiB |

入口增加约 31 KiB，约 15 KiB 来自独立的 CodeMirror State，其余包含语言目录、文档协调和工作台交接逻辑。完整编辑器及语法目录加载器仍在动态入口。FilePane 的静态依赖减少约 302 KiB。

在本机使用 Node 24.13.0 和两个 `PassThrough` 连接生产 RemotePeer。让四个文件读请求处于等待中，另排队一个对话回读，预热 10 次后连续发 200 个 `interaction.respond`。从客户端调用到服务端接收的 p95 为 0.063 ms，本地往返 p95 为 0.119 ms。取消后服务端收到 4 次中止，第 5 个请求始终没有发送。这里没有真实 SSH 网络或大响应字节竞争。

模拟时钟下，10 个可见文档一分钟内的安静检查次数在 30 到 40 之间，测试包含一次无事件外部修改。旧策略按 4 秒一次推算为 150 次。缩减空闲请求会延长无事件外部写的发现时间，保存请求仍独立检查版本。

## 仍需验证和独立后续

- 发布前在有授权的远端工作区补测 SSH / WSL 的断线、重连、目标切换和大流量并发。复测原生输入法、多屏 Pin、浏览器退出和其他桌面平台。
- 本轮保留整文件文本编辑、既有 Office 组件以及独立预览器。分段编辑、Web Range、超大表格和面向额外语言包的分发机制均未引入。
- 自动合并与按块采纳需另行校验共同基线、替换范围、版本失效、输入法和撤销。保留固定磁盘快照作为可用路径。
