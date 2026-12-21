# OMP Studio 文件工作台架构升级方案

> **v1.1 · 评审修订，首轮实现见[架构与验收记录](../docs/architecture/file-workbench.md)**　基于 [v0.2.20 · 22f693d8](https://github.com/the-snowpear/omp-studio/tree/22f693d88b9606138132003f3ffbb15f784c9dbc) 审查。第 1 节列出已确认的产品选择。本文将首轮必做、需验证的原型和后续增强分开，实验结果仅适用于注明的环境。

> 本文保留设计时的现状、源码行号和验收目标。工作树已接入 M0–M3 主流程，A21 使用固定磁盘快照。分段读写、额外语言包和自动合并仍为后续工作。未验证的平台见[验证范围](../docs/architecture/file-workbench.md#validation)。

**用户在 Agent 工作时，能看懂它改了什么，保住自己正在编辑的内容，并把想讨论的片段准确地交回对话。** 这三件事是本次升级的成败标准。文件树、对话链接、文件窗口、变更卡和 Git 面板要对同一个文件给出一致的解释，并明确各自显示的版本。

[产品边界](#scope) · [现状与证据](#baseline) · [总体设计](#design) · [文件身份](#identity) · [语言与关联](#languages) · [共享编辑](#editing) · [冲突与保存](#saving) · [差异审阅](#review) · [加入对话](#context) · [读取与预览](#resources) · [施工与回退](#delivery) · [性能](#performance) · [验收](#acceptance)

### 本轮评审决定

| 改动 | 本轮采用的方案 | 验收依据 |
| --- | --- | --- |
| 磁盘变化 | [事件触发核对，按目标调度兜底检查](#change-detection)。安静文档降低频率，编辑和比较仍保持较短间隔 | A19 |
| 并发与保存 | [纯状态转换与副作用执行分离](#transitions)。所有新版本观察走同一入口，旧确认不能授权新版本 | A01–A04、A20 |
| 冲突审阅 | [双栏手动替换原型与三方判定](#merge)。首轮保证可靠比较，交互原型未通过则降级。自动合并另行验收 | A21 |
| 持久身份 | [离线入口、安装绑定、运行期连接](#binding) 分开。Host 正常重启不应使项目语言关联丢失 | A05、A07、A17 |
| Git 与传输 | [补丁按字节硬上限处理](#git-budget)，[文件读取复用已有取消通道](#cancellation)。分段浏览留到 M4 | A11、A15、A22–A23 |
| 选区交接 | [受保护的富文本胶囊与异步回执](#selection-payload)，保留来源、范围及快照语义 | A12–A13、A24 |

<a id="scope"></a>

## 1. 产品范围与交付选择

### 三项已确认的决定

| 决定 | 本轮要求 | 明确留到后续 |
| --- | --- | --- |
| AI 原生文件工作台 | 支持可靠的多视图编辑、预览、文件审阅和对话联动。保留接入语言服务所需的文档身份、版本和变更事件 | LSP、全项目符号索引、跨文件重构、任意代码扩展宿主 |
| 首轮语言支持 | 统一内置语法识别，支持临时手动切换、项目文件名与后缀关联、恢复自动识别 | 额外语言包独立规划。官方包下载、本地 TextMate 导入均不列入首轮 |
| 未保存选区 | 点“添加到对话”或触发同一快捷键时，明确提供 **引用磁盘位置** 和 **附上当前选区** 两个操作，允许取消 | 不自动保存源文件，不自动发送消息，不静默选择其中一种 |

**首个可独立交付的补丁**处理比较版本漂移和 Diff 静默失败。**首轮产品交付**包含第 11 节 M0–M3，覆盖上表全部行为。大文件只读和跨端资源增强按 M4 单独验证。对 [#129](https://github.com/the-snowpear/omp-studio/issues/129) 应分别说明“识别与切换内置语言”和“安装额外语言包”的进度，前者交付不能代替后者。

### 一条贯穿全案的用户旅程

1. 用户在 SSH 项目的对话里点击 `src/solve.m#L6-L19`。文件窗口打开在原目标，选中第 6 到 19 行。已有脏稿时聚焦原缓冲，明确提示引用行号与草稿可能有偏移。
2. 项目使用 Octave。用户从状态栏切换到 Octave，再选择“将 .m 关联到本项目”。同项目的文件窗口、可判定来源且未明确声明语言的工具代码和 Diff 都识别为 Octave。缺少对应引擎的视图展示原文和原因。另一个 Objective-C 项目不受影响。
3. 用户把文件固定到独立窗口，另一个视图在开头插入两行。当前视图仍锚定原来的代码，光标、选择与滚动分别维护。
4. Agent 写入磁盘 v2，工作台收到提示后核对版本。用户打开比较后磁盘又变为 v3，比较窗保留 v2 并标记过期。旧确认不能覆盖或采用 v3。若已启用交互比较，用户可在核对新版本后将指定范围应用到草稿，随后仍须明确保存。
5. 用户切到工作区 Diff，能看到“暂存区 → 磁盘”。返回草稿，选中代码添加到对话。用户可引用磁盘位置，或附上眼前这段草稿原文。取消和任一选择都不保存源文件。
6. SSH 中断后，原草稿仍在。连接恢复时先核对目标和磁盘状态，任何不确定的写入结果都不能触发自动重写。

### 方案取舍

| 方案 | 适用场景 | 本次判断 |
| --- | --- | --- |
| 补后缀与标签 | 修复某一种文件的显示 | 无法覆盖多视图、确认版本、引用和 Diff 完整性 |
| **分阶段重建文件识别、文档状态与审阅链路** | 复用已验证的解析器和文件服务，按用户入口逐步迁移 | 推荐。每一步可单独验收，先保护数据，再增加能力 |
| 整体更换编辑器与插件平台 | 已决定交付完整 IDE | 当前没有证据证明替换 CodeMirror 能解决上述跨模块错误，迁移风险高 |

<a id="baseline"></a>

## 2. 现状、证据与优先级

问题最早来自“文件预览只识别成 TXT”。原 issue 没给文件名、打开入口或截图，无法反推报告者具体遇到哪条分支。下面的结论来自当前代码、合成样本和局部实验。

| 优先级 | 证据 | 影响与处理 |
| --- | --- | --- |
| P0 | [compare、refresh 与 save](../apps/renderer/src/files/fileDocuments.ts#L51-L103) 分开读写 `diskText` 和 `external`。[界面](../apps/renderer/src/files/FilePane.tsx#L206-L210) 以布尔值请求覆盖。内存 Host 对照可复现 | 用户看着 v2 能覆盖未展示的 v3。先绑定快照和确认版本 |
| P0 | [Git 进程](../apps/desktop/src/git-process.ts#L152-L175) 超限拒绝，[文件窗口](../apps/renderer/src/files/FilePane.tsx#L75-L98) 将失败、二进制与空补丁归到空串，成功时也丢掉截断标记 | 用户看不到审阅不完整的原因。先保留结果状态，再重构行展示 |
| P1 | [窗口标签与路径候选（审查基线）](https://github.com/the-snowpear/omp-studio/blob/22f693d88b9606138132003f3ffbb15f784c9dbc/apps/renderer/src/files/fileTypes.ts#L18-L61)、[编辑器匹配](../apps/renderer/src/files/FileTextEditor.tsx#L174-L181)、[工具高亮](../apps/renderer/src/highlight/toolCodeHighlight.tsx#L41-L64) 各自推断 | 同一个文件可能显示 TXT、有语法着色、却无法从裸文件名进入点击探测 |
| P1 | [编辑事务](../apps/renderer/src/files/FileTextEditor.tsx#L106-L126) 每次转全文，再在其他视图整篇替换 | 选区偏移和输入成本随文件体积上升。改为传播变更 |
| P1 | [选区回调](../apps/renderer/src/files/FilePane.tsx#L143-L147) 只传行号，[Composer](../apps/renderer/src/workbench/AppShell.tsx#L3034-L3047) 插入路径与文字。链接解析接受范围但丢弃终点 | 当前草稿与模型按路径读取的内容可能不同 |
| P1 | [流控名单](../apps/desktop/src/remote/traffic.ts#L17-L36) 使用旧的 `*.file.read`，实际 [Host 路由](../packages/host-client-api/src/facade/workspace.ts#L161-L183) 使用 `readText` 和 `readChunk` | 三种请求信封实测都走 normal。仍有控制预留与物理切片，缺少 bulk 专有的并发和读取消能力 |
| P2 | [Web 文件端点](../apps/desktop/src/web/server.ts#L243-L287) 顺序发送，[工作簿](../apps/renderer/src/files/SpreadsheetPane.tsx#L56-L82) 整体载入。部分资源只判断标签可见性 | 先验证跳页、拖动、内存和最小化行为。尚无生产负载数据支持全面重写这些预览器 |

### 2.1 语言覆盖实验

取 `@codemirror/language-data` 6.5.2 的 143 个语言描述，在本地 Bun 中逐一加载，全部成功。对后缀转小写去重后构造 223 个 `example.<后缀>`。使用现有文件窗口匹配规则，219 个进入普通文本类并命中 CodeMirror，其中 **182 个显示 TXT，且同名裸文件名未通过行内候选初筛**。这 182 个中有 29 个还能命中当前 Shiki 路径映射。219 个中有 153 个未命中该映射。当前 Shiki 注册 57 项语法。

这是规则覆盖实验。样例数不能换算成实际用户命中率，描述加载成功也不能证明所有生产包都能正确着色。`hello.lua` 与 `src/hello.lua` 的探测差异说明路径候选应独立治理。

### 2.2 为什么保留前几版的基础

| 既有能力 | 本次沿用 | 需要补的边界 |
| --- | --- | --- |
| [独立 Host 与响应](../docs/architecture/conversations/studio-responsiveness-architecture.md) | 控制预留、读取分流、未知结果先核对 | 文件真实操作名、取消生命周期、重连后的重新确认 |
| [内容解析](../docs/architecture/conversations/conversation-content-architecture.md) | ContentPolicy、Markdown、Shiki Worker、受限资源路由 | 文件中间编辑、显式语言与预览预算 |
| [对话目录](../docs/architecture/conversations/sidebar-directory-architecture.md) | 按来源隔离、连接代次、迟到结果失效 | 连接变化后保留脏稿，重新确认文件归属 |
| [工具投影](../docs/architecture/conversations/toolchain-parsing-architecture.md) | 工具归属、确认与部分结果、历史公开视图 | 共享行展示，继续保留各自的证据、统计和脱敏范围 |
| [窗口与停靠](windowing-architecture-upgrade-plan.md) | Dock、Pin、浮窗、可见性和实例迁移 | 视图可销毁，脏稿和未决写入必须有文档持有者 |
| [Connect 规划](omp-studio-connect-plan.md#state-scope) | 预留目标和授权上下文 | 本轮仅在同一 Renderer 工作台内共享内存文档。多设备编辑副本分别保存并核对磁盘版本 |

<a id="design"></a>

## 3. 总体设计与模块归属

**同一份文件可以有多个视图，每份可编辑文档只有一个写入协调者。** 文件服务给出可访问的对象与磁盘事实。文档持有编辑状态和保存意图。视图只保存用户在该窗口的阅读位置、选区与面板模式。语言与预览结果可按输入重新生成。

```mermaid
flowchart TD
  Entry["文件树、浏览器、对话、批注"] --> Ref["解析引用与来源策略"]
  Ref --> Access["工作区、系统文件或会话资源适配"]
  Access --> Facts["已确认身份、版本与能力"]
  Facts --> Language["格式与语言判定"]
  Facts --> Doc["共享文档与纯状态转换"]
  Hints["工具、Git、回执、可见性与定时检查"] --> Schedule["按目标合并核对请求"]
  Schedule --> Access
  Facts --> Lease["按版本读取的资源租约"]
  Doc --> Views["独立编辑视图"]
  Doc --> Preview["文本预览"]
  Lease --> Media["表格、图片、PDF、媒体、Office"]
  Language --> Views
  Language --> Review["统一审阅行与状态展示"]
  Doc --> Compare["磁盘快照与草稿比较"]
  Compare -->|仅提交草稿变更| Doc
  Git["工作区、暂存区、提交"] --> Review
  Tools["已公开的工具变更"] --> Review
  Doc --> Add["位置引用或选区快照"]
  Add --> Composer["目标对话草稿"]
  Doc --> Save["执行读取、条件保存与回执核对"]
  Save --> Access
```

### 3.1 现有代码如何迁移

下表中新增模块名是建议落点。优先在现有包内提取纯函数和状态对象，出现明确的第二个消费者后再决定跨包共享。Renderer 路径相对 `apps/renderer/src/`，Desktop 路径相对 `apps/desktop/src/`。

| 责任与所有者 | 原入口 | 目标落点及应删除的重复逻辑 |
| --- | --- | --- |
| 来源与定位，Renderer | [fileLinks](../apps/renderer/src/files/fileLinks.tsx)、[formats](../apps/renderer/src/files/formats.ts)、[references](../apps/renderer/src/files/references.ts)、[filePathMeta](../apps/renderer/src/conversation/filePathMeta.ts)、[pathResolution](../apps/renderer/src/files/pathResolution.ts) | `files/references.ts` 负责结构化位置、锚点和普通路径规则。工具专有选择器留在工具适配器，删除通用范围二次拆解 |
| 格式与语言，Renderer | [Explorer](../apps/renderer/src/explorer-types.ts)、[Shiki](../apps/renderer/src/highlight/languages.ts)、[批注](../apps/renderer/src/annotations/AnnotationSourceView.tsx)、[会话资源](../apps/renderer/src/capabilities/LocalFilesPane.tsx) | `files/formats.ts` 区分视图类型，`languages/catalog.ts` 和 `languages/resolve.ts` 负责轻量元数据与选择。删除各窗口的独立扩展名语法表，保留图标、敏感文件与产品提示策略 |
| 文档归属，Renderer | [FileDockInstances](../apps/renderer/src/files/FileDockInstances.tsx)、[fileDocuments](../apps/renderer/src/files/fileDocuments.ts) | `files/documentStore.ts` 负责实例、别名、持有与释放。`FileDocument` 保留现有入口，转发事件和发布快照 |
| 状态转换与执行，Renderer | [FileDocument](../apps/renderer/src/files/fileDocuments.ts#L18-L141)、[关闭确认](../apps/renderer/src/files/FileCloseDialog.tsx) | `files/documentReducer.ts` 决定状态和待执行操作，`files/documentEffects.ts` 执行 I/O 并回送结果。关闭与释放共用同一未决判定 |
| 变更感知，Renderer | [事件过滤](../apps/renderer/src/files/FileDockInstances.tsx#L32-L35)、[路径缓存](../apps/renderer/src/files/pathResolution.ts#L169-L171) | `files/fileChangeCoordinator.ts` 只负责订阅、合并与定时核对。文档接入后移除各自的 4 秒定时器，保留路径缓存的独立职责 |
| 编辑与显示，Renderer | [FilePane](../apps/renderer/src/files/FilePane.tsx)、[FileTextEditor](../apps/renderer/src/files/FileTextEditor.tsx)、[structured-editor](../apps/renderer/src/structured-editor/extensions.ts) | `files/editorBinding.ts` 连接事务，`FilePane` 编排模式与动作。保留配置表单的受控模式，移出整篇镜像、资源获取、Git 查询 |
| 审阅，Renderer | [gitMarks](../apps/renderer/src/files/gitMarks.ts)、[GitPatch](../apps/renderer/src/git/GitPatch.tsx)、[ChangesPanel](../apps/renderer/src/conversation/ChangesPanel.tsx) | `git/parsePatch.ts` 产出唯一 Git 结构。共享行展示放在 `review/`，工具卡从既有行模型适配。移除第二个 Git hunk 扫描器。仅在文件窗口按需加载草稿比较适配器 |
| 对话交接，Renderer | [fileActions](../apps/renderer/src/files/fileActions.ts)、[AppShell](../apps/renderer/src/workbench/AppShell.tsx)、[ChipComposer](../apps/renderer/src/composer/ChipComposer.tsx) | 将现有的 `addContext` 收敛为有类型的插入请求，异步返回已插入、取消、受阻或失败。选区内容使用 Composer 的受保护文本入口 |
| 真实读取与写入，Host | [fileBackend](../apps/renderer/src/files/fileBackend.ts)、[workspace-files](../apps/desktop/src/workspace-files.ts)、[system-files](../apps/desktop/src/system-files.ts)、[file-io](../apps/desktop/src/file-io.ts) | 继续由 Host 确认规范路径、文件身份、编码、权限和写入版本。真实 / 演示源共用结果形状，演示只在 Renderer 注入 |
| 媒体与流控，Desktop / Web | [file-resources](../apps/desktop/src/file-resources.ts)、[Web server](../apps/desktop/src/web/server.ts)、[remote/traffic](../apps/desktop/src/remote/traffic.ts) | 抽取范围计算、版本失效与取消语义，保留各自授权、传输和释放实现。M0–M3 无需引入新的 OMP Runtime 服务 |

### 3.2 不能跨越的边界

- Renderer 通过既有 StudioClient、preload、Web 和受控资源 URL 访问数据。路径包含性、符号链接与可写性最终由对应文件服务判断。语言、MIME、图标和项目关联均不能扩大访问范围。
- `workspace.file.*`、`fs.file.*`、会话资源、历史工具结果和外部 URL 保留各自的访问语义。工具结果只消费已公开内容。预览环境使用演示来源，禁止真实回退或实际写入。
- [ContentPolicy](../apps/renderer/src/content/policy.ts) 继续决定能否识别路径、打开资源和执行动作。受限 MCP 正文、普通 API 名和网络路径不会因新增后缀而开始自动探测。外部图片沿用用户点击策略。
- 沿用[工程分层](../AGENTS.md)和[现行架构指南](../docs/architecture/conversations/README.md)。不在 Renderer 加入 Node 或 Electron 访问，不在多层重复验证 Host 返回值，不把编辑器状态写进 Bridge 或 Runtime。
- 在 [架构测试](../scripts/architecture.test.mjs) 允许的依赖方向内复用类型。已有 [file-viewer-shared](../apps/desktop/src/file-viewer-shared.ts) 可承载桌面专用类型，Desktop 与其 Web 端点共用的 Range 实现优先留在包内。多个客户端真正共用的数据字段进入 client-contract，禁止新增从 Renderer 到 Desktop 的运行时值导入。

<a id="identity"></a>

## 4. 文件身份、定位与生命周期

<a id="binding"></a>

### 4.1 三层身份、磁盘版本与编辑修订

| 对象 | 构成与用途 | 变化时如何处理 |
| --- | --- | --- |
| 持久视图描述 | 当前 [FilePanelDescriptor](../apps/renderer/src/dock/types.ts#L36-L38) 的目标、来源、工作区、路径、文件 ID、窗口归属与视图位置 | 恢复时重新 inspect。旧 ID 是定位提示，禁止据此直接写入 |
| 已绑定文档 | 应用配置与演示域、已核实的服务安装标识、目标、来源、工作区和规范 fileId。会话资源另带 sessionId 与 URI | 确认后才可共享缓冲或读取相应项目偏好。不同安装之间隔离 |
| 运行期连接 | authorityId、authorityEpoch、本地连接代次、文档实例号和操作序号 | 关闭重开、连接切换或请求被替代时丢弃失效读取。已发写入转入核对，不能随连接一起遗忘 |
| 磁盘快照 | 文件身份、Host 返回的 opaque version、编码、BOM、换行格式、实际文本或只读资源 | 用于分块读取、比较和条件保存。版本不作大小比较，也不能当内容摘要 |
| 编辑与视图 | 文档内部递增 revision、独立 viewId、当前语言决策修订 | revision 管派生结果，viewId 管选区和滚动。窗口重新停靠不能改变文档归属 |

**三个时点分别处理。** [SSH 握手](../apps/desktop/src/remote/server.ts#L38-L46) 的 remoteTargetId 持久化在目标状态目录中。[远端 Host](../apps/desktop/src/remote/host.ts#L125-L130) 和 [Windows 本地锁](../packages/platform-win32/src/authority-lock.ts#L272-L277) 获取运行权限时会生成新的 authorityId。只根据 authorityId 判定换机，会把正常重启误判为另一套安装。

1. **离线恢复。** 按配置域、演示域、targetId、来源、workspaceId 或 sessionId 和路径提示找回占位实例。`targetId === null` 仅在当前服务域内表示本地。不同 Web 主机上的 null 不能共享身份。占位实例可显示已持有的草稿，不能写回或套用尚未核实的持久规则。
2. **安装绑定。** 使用可信的本机配置域或经连接层确认的远端安装标识。远端握手字段未必已暴露给 Renderer，先核实 bootstrap 可用字段。确有缺口时由连接层投影最小不透明绑定值，不从地址或路径猜测。绑定值只用于区分来源，权限仍由 Host 确认。核对成功后原位登记正式键。已有干净实例可复用，两个带改动的实例必须保留两份供人工处理。
3. **连接重建。** 沿用 [ProjectReads](../apps/renderer/src/conversationWorkspace/projectReads.ts) 和 [目录控制器](../apps/renderer/src/sidebar/directory/targetController.ts) 的失效通知。相同安装重启后重新 inspect、核对未决命令与磁盘版本，再恢复原稿。安装变化则冻结旧稿和未决操作，另开新来源的视图。旧端无法核实安装时保留本次连接内的编辑能力，但禁用跨连接的旧稿直接写回和持久项目关联。

### 4.2 从路径到窗口

1. 将入口给出的路径、来源上下文、选区和锚点解析一次。`FileReference` 可增补 `endLine`、`endColumn`，向 `FileOpenIntent` 及实际导航传递。目录分流到浏览器。显式 Markdown 链接按当前文档目录解析，工具的 `:raw`、哈希行标记与 URI 在进入公共解析前单独处理。
2. 路径形式使用 1 基行列，`#L6-L19` 包含两端。编辑器内部使用 UTF-16 偏移和半开区间，选区尾正好位于下一行行首时不多算一行。越界或起止倒置需显示无法精确定位，禁止静默指向其他行。普通标题锚点保持 Markdown 导航。
3. 普通行内文件名仅在策略允许且置信度足够时进入现有 [批量路径队列](../apps/renderer/src/files/pathResolution.ts#L10-L24)。保留 40 ms 聚合、每批 64 条及缺失失效策略。路径不存在、暂未分类和连接失败分别处理。点击时由原目标再次确认。
4. 对同目标、同来源、同工作区的相同打开请求合并正在进行的 inspect。确认后用 fileId 找文档，再按窗口归属决定聚焦或新建视图。别名只指向已确认身份。不同文件 ID 不因路径字符串相同而自动合并。
5. 绝对路径只有在既有可信入口确认项目归属并完成工作区解析后才能以项目身份打开。系统路径和项目身份保持隔离。两个入口指向同一物理文件时，依赖 Host 版本冲突保护，禁止悄悄合并两个有修改的草稿。
6. 首次读取与升级恢复都需检查 owner 是否仍有效。切换会话、目标或取消打开后，不向当前焦点窗口补开旧请求。重入已打开文档时，保留正在进行的编辑。版本不明的历史行号只能作为导航线索。

### 4.3 打开、隐藏、迁移与释放

| 场景 | 文档 | 视图和资源 |
| --- | --- | --- |
| 多视图或 Pin 迁移 | 新视图先登记，旧视图再释放。最后一个持有者离开才考虑回收 | 每个 viewId 独立保存光标、滚动、选择、缩放及显示模式。迁移不新增写入者 |
| 面板不可见、系统窗口最小化 | 无活跃视图时停止轮询。保留草稿和未决保存 | 统一使用标签可见与所属 document 可见的交集。取消高亮、表格与媒体任务，释放重型租约。可见后以新代次恢复 |
| 外部删除、移动、同路径重建 | 保留脏稿，停止向旧地址写入。已知的受控改名需重新 inspect 并核对原归属 | 路径派生的 ID 可能随改名变化。无充分证据时要求重新定位或复制内容 |
| 最后一个视图关闭 | 干净且无未决操作才释放。脏稿进入现有[关闭确认](../apps/renderer/src/files/FileCloseDialog.tsx)。保存中、结果未知独立计入未解决事项 | 释放订阅、计时器、缓存和租约。取消关闭可回到文档。Web 沿用 beforeunload 的能力边界 |
| 切换演示模式 | 真实文档的未保存状态独立保留或走既有关闭确认 | 演示只读写内存偏好和样例，不得污染真实缓存、关联、路径和剪贴内容 |

<a id="change-detection"></a>

### 4.4 事件触发核对，按目标调度兜底检查

**事件告诉我们该检查哪里，文件服务决定实际版本。** [现有订阅](../apps/renderer/src/files/FileDockInstances.tsx#L195-L218) 使路径分类缓存失效，根客户端订阅还依赖路径解析回调。直接从文件树打开时不能依赖它已经建立。新协调器在目标出现第一份活跃文档时接入事件，最后一份离开时撤销常规调度。未决保存由独立的回执流程持有。

同一工作台内按目标与连接代次复用根订阅。相关会话订阅转交 `conversation.changed` 内的工具和轮次信号，窗口只上报可见性与焦点。路径分类失效、Git 失效和文件内容核对分别调度，不能用一次全量刷新代替三种动作。

| 信号 | 检查范围与优先级 |
| --- | --- |
| 文件写入回执 | 优先按请求归属、规范 fileId 与来源匹配。自己的回执先交写入状态机，避免把自己的保存误报为外部修改 |
| 工具完成 | 有可靠落盘路径时尽快检查对应可见文档。工具名或参数只能提供线索。无精确路径时按工作区合并，对取消或部分失败的调用仍考虑已落盘部分 |
| Git 仓库变化 | 先使该仓库的审阅结果失效。仅有暂存变化时无需重读全部正文。可能涉及工作树且路径不明时按工作区限速核对 |
| 轮次结束、事件缺口、恢复可见、重新获焦 | 合并同目标提示，优先当前活动文件。重连先核对安装与连接代次，禁止旧消息命中新目标 |
| 外部编辑器、独立终端等无可靠事件的写入 | 通过低频检查兜底。不将跨平台文件监听服务作为首轮前提 |

**防止漏查。** 每份文档维护待检查序号和已处理序号。接到提示时递增前者，同一文档至多一个 inspect 在途。开始查询时记录序号，完成后仅结算本次覆盖的提示。期间又发生变更时补查一次，持续有提示时按同样规则合并。保存或加载期间不吞掉失效，结束后再核对。查询失败不确认版本，按退避重试，隐藏时保留待检查标记。过期响应与告警均不能推进已确认的比较版本。

**调参起点，待 M0 测量。** 精确变更在空闲时立即入队，同源突发事件合并 100–250 ms，设置最长合并等待，避免持续写入导致永远不检查。活跃编辑、脏稿和比较视图先保留约 4 秒兜底，安静的干净可见文档从 15 秒试起，远端实测后再考虑 30 秒。所有视图不可见时暂停常规检查。每目标使用一个唤醒计时器、去重队列与有界并发，错开不同文件的到期时间。一个计时器并不会把多个 inspect 合成一次 RPC。

<a id="languages"></a>

## 5. 格式与语言识别

### 5.1 分开回答四个问题

| 问题 | 决策依据 | 示例 |
| --- | --- | --- |
| 可以怎样读取 | Host 类型、大小、编码、权限、区域与版本 | 未知 MIME 不能证明是文本。二进制不得通过“纯文本”选择变为可写 |
| 默认怎样打开 | 格式与当前客户端可用的查看器 | SVG 先看图、CSV 看表格、Markdown 支持分栏、普通源码默认编辑 |
| 内容属于什么语言 | 用户选择、项目规则、文件名、复合后缀、可用的首行提示 | CMakeLists.txt 优先于 .txt，.m 有多种候选 |
| 当前能做什么 | 本地语法实现、视图策略、预算及加载结果 | 可编辑、可着色、可折叠、仅文本、过大或加载失败分别表达 |

一份轻量目录维护稳定语言 ID、名称、别名、精确文件名、后缀和可用的引擎键。CodeMirror 描述与 [Shiki 显式加载表](../apps/renderer/src/highlight/languages.ts) 是能力来源。优先评估静态描述加显式覆盖，按实际依赖决定是否提取纯数据。文件树、普通链接和首屏不应仅为名称加载编辑器实现或全部语法。标签不能反向决定是否加载解析器。

**M1.1 先做生产包对照。** 本地已有 dist 中，language-data 分块 gzip 后约 3.7 KB，静态引用约 345 KB gzip 的 CodeMirror 主块。现有 [Vite 分包](../apps/renderer/vite.config.ts#L78-L81) 能拆分语法模块，但元数据自身大小不足以说明首屏成本。分别测空工作台、首次渲染文件树和第一次打开源码的实际加载及执行增量。若提前拉入编辑器，先尝试延迟索引或分离轻量表。必要时才引入生成脚本和同步检查。

```ts
// Renderer 内部的建议形状。引擎加载函数由对应适配器持有。
type LanguageDecision = {
  id: string | null
  reason: "manual" | "projectName" | "projectSuffix" | "filename"
    | "suffix" | "firstLine" | "ambiguous" | "unknown"
  candidates: readonly string[]
  codeMirror?: string
  shiki?: string
  revision: number
}

type SyntaxState =
  | { kind: "loading" }
  | { kind: "active", engine: "codemirror" | "shiki" }
  | { kind: "plain", reason: "selected" | "unknown" | "unavailable" | "overBudget" | "loadFailed" }
```

`id = "plaintext"` 表示用户明确关闭语法。`null` 表示尚无可靠语言。加载中、加载失败或被预算拦截时，保留已识别的名称。头部显示文件类型，状态栏显示实际语言和能力。未知类型可显示真实后缀与“未识别”，不再默认声称文件是 TXT。

### 5.2 识别优先级与作用域

1. **文件窗口手动选择**属于当前打开的文档，同一缓冲的多个视图同步。关闭最后视图后失效。选择“自动识别”只清除临时选择，仍使用项目规则。选择“纯文本”是有效覆盖。
2. **用户创建的项目规则**先匹配精确文件名，再匹配最长后缀。单独的“移除项目关联”操作恢复内置判定并即时刷新未手动覆盖的视图。设置关联前列出命中范围和将被替换的规则。
3. **内置规则**按精确文件名、最长复合后缀、普通后缀判定。对明确的歧义保留候选。无后缀或候选冲突时，仅在已经获得文本首行的情况下使用可信 shebang 等线索。没有依据时提示选择，不按第三方数组顺序猜测。常见稳定默认值应显式登记并有测试。
4. **代码块与工具片段**优先使用来源明确声明的语言。能确认目标与工作区的路径片段可用对应项目规则。无归属的历史片段使用公开元数据和内置规则，不借用当前焦点项目。切换语言只改变呈现，不重写对话内容或统计。

**项目规则存储建议。** 在 [filePreferences](../apps/renderer/src/files/filePreferences.ts) 旁维护版本化的本客户端偏好。键包含已核实的安装绑定、targetId 和 workspaceId，排除运行期 authorityId、epoch 和连接代次，值仅含匹配类型、基名或后缀、语言 ID。首轮不修改用户项目文件，不默认跨设备同步，不保存正文或绝对路径。扩展名统一小写，精确文件名按所属目标的既有大小写规则匹配，平台信息不足时保留精确拼写。没有可靠项目归属时仅可临时切换。演示偏好保存在内存。存储失败要说明本次生效范围，未知语言 ID 降为自动并保留修复入口。

### 5.3 语言菜单和降级

点状态栏语言项打开可搜索菜单。顶部列出当前语言、命中依据及“自动识别 / 纯文本”。搜索支持名称、别名和扩展名。剩余项目按与当前文件的相关性排序，标出“编辑语法”“仅着色”或当前不可用原因。项目关联是单独操作，选择语言不会隐式修改整个项目。窄窗将同一入口收至更多菜单。键盘可筛选、确认、Esc 取消，关闭后焦点与选区返回编辑器。

| 场景 | 实现建议 | 用户看到的结果 |
| --- | --- | --- |
| CodeMirror 原生支持 | 通过现有 Compartment 更换语法，保留编辑状态。异步完成时检查文档和语言修订 | 不重读文件，不重建编辑历史，语法可用后显示实际语言 |
| 只有 Shiki | M1.2 保证预算内可在只读源码预览与相应只读片段中着色，编辑器可继续输入。Git Diff 在 M3.1 接入 | 状态栏显示“仅只读着色”，提供只读查看入口，不承诺原生折叠与语法服务 |
| 引擎失败或过大 | 优先保证正文、复制和编辑可用，提供重试或手动切换。禁止同一失败任务无界重试 | 例如“Zig · 超出着色范围”“Lua · 语法加载失败” |
| 无可靠匹配 | 显示候选或未识别，用户可选任何已有允许的语法 | 可以把自定义后缀关联到已知语言，保持文件格式与权限 |

Shiki 复用 [Worker 预算](../apps/renderer/src/highlight/protocol.ts#L1-L6) 和[缓存池](../apps/renderer/src/highlight/pool.ts)。现有单次输入上限是 96 × 1024 个字符串单元，按 `string.length` 计算。不能把它等同于 UTF-8 字节。只在明确需要着色时请求，按文档实例、编辑修订和语言修订验收结果。不能把每次按键转换成全文件 Worker 任务。缺乏跨行词法上下文时允许朴素展示。

**可选增强。** 编辑态 Shiki 装饰另做实验。绘制可限制在视口与缓冲区，词法输入必须有可靠的跨行上下文。允许短期保留仍能正确映射的装饰，失效部分局部降级，避免每次按键清空整篇。复用语义颜色与主题变量，验证多行注释、字符串、快速输入、中文组合输入和亮暗切换。未达标就保留只读着色，不阻塞手动语言与项目关联。

### 5.4 首轮样例与负例

| 输入 | v0.2.20 观察 | 应验收的行为 |
| --- | --- | --- |
| `hello.lua`、`app.cc` | 显示 TXT，实际能加载 Lua、C++ | 显示正确语言，真实挂载能着色。策略允许的裸名可成为候选 |
| `CMakeLists.txt` | 编辑器认作 CMake，标签为 TXT | 精确名识别为 CMake。普通 `notes.txt` 不变 |
| `example.m` | 编辑器首项 Mathematica，工具为 Objective-C，另有 Octave | 可见歧义，同项目规则生效。缺某引擎时降级，绝不改用另一个候选冒充 |
| `app.svelte`、`config.jsonc`、`main.zig` | 只有对话路径映射可用 | 正确显示语言，预算内提供着色路径，清楚标记能力边界 |
| `demo.cu`、`.acme` 自定义后缀 | 当前配置无可靠自动覆盖 | 允许临时选择、项目关联和删除规则，无需先安装插件 |
| `.env.production`、`.env.example` | 存在独立敏感标识规则 | 语法选择不改变敏感标识、权限和对话插入检查 |
| `client.query`、`obj.key`、链接内代码、受限 MCP 文本 | 可能很像文件名 | 保留普通代码和内容策略。不能将全部后缀直接并入自动探测集合 |
| `.svg`、`.csv`、`.md`、图片改名为 `.txt` | 格式与语法可能指向不同能力 | 视图路由、二进制判断和是否可保存独立于语言选择 |

<a id="editing"></a>

## 6. 共享文档与增量编辑

### 6.1 状态分工

建议继续以 `FileDocument` 作为现有窗口的外观接口，内部拆出共享文本、磁盘快照与保存协调逻辑。普通表单、配置页的受控字符串模式继续独立工作。只读媒体不创建文本缓冲。

```ts
// 仅存在于 Renderer 内，Host 收到的仍然是已有写入契约。
import type { Text, ChangeSet } from "@codemirror/state"

type TextFormat = {
  encoding: "utf8" | "utf16le" | "utf16be"
  bom: boolean
  lineEnding: "lf" | "crlf"
}
type DiskSnapshot = Readonly<{ version: string, text: Text, format: TextFormat }>
type Edit = { viewId: string, baseRevision: number, changes: ChangeSet }
type Draft = Readonly<{ revision: number, text: Text }>
type WriteIntent = Readonly<{
  operationId: string
  documentInstance: string
  targetGeneration: number
  expectedVersion: string
  draft: Draft
  format: TextFormat
}>
```

| 状态 | 唯一所有者 | 更新约束 |
| --- | --- | --- |
| base，最后确认的磁盘基线 | 文档 | 成功读取、明确保存或核对成功后替换。普通 inspect 不能推进 |
| draft，当前编辑内容 | 文档 | 接收合法事务后推进 revision。撤销也产生新 revision |
| observed，最新有效外部信息 | 文档 | 驱动提醒和比较失效。不参与覆盖授权 |
| compared，用户看到的只读快照 | 比较视图持有，文档验证 | 内容、版本、格式一同更新。多个窗口可以看到不同版本，不能互相代为确认 |
| pending，已提交或待核对的写入 | 文档 | 记录当时的文本、格式、版本、请求 ID 与归属。后续输入不会修改这份快照 |
| selection、scroll、history、IME、局部模式 | 视图 | 同文档各自维护。比较窗的磁盘侧固定只读，草稿侧经文档发起变更，块操作不发起保存 |

### 6.2 一次按键如何传播

1. 视图发出基于 revision r 的 CodeMirror 变更。文档校验实例与 r，按事务顺序更新共享 Text，产生 r + 1。由同一 Renderer 同步串行接收，不引入网络协同协议。
2. 源视图已应用该事务，其他视图只接收 ChangeSet。镜像事务标记来源并设置 `Transaction.addToHistory.of(false)`，禁止二次回传。选区、阅读锚点、Git 行号装饰按同一变更映射。
3. 正常路径不执行全量替换。落后的只读视图缺少连续变更时，可从新快照恢复。若落后视图带有本地未交付输入，先用可用变更记录映射互不相交的修改。出现重叠或无法证明可合并时保留待处理文本并提示，不允许用旧全文覆盖共享文档。输入法组合期间不得重挂编辑器或丢弃组合文本。
4. 未修改 → 已修改可快速判断。撤销、重做或内容可能恢复基线时执行精确相等检查，使用结构共享和长度短路。禁止仅按 revision 判脏。常规输入无需拼出完整字符串。保存、完整复制和确需全文的消费者按 revision 延迟生成，短时共享后释放。
5. 状态栏只订阅位置、格式和保存状态。文件头只订阅名称、脏标识及统计。Git 查询基于仓库和磁盘失效，禁止每次按键刷新。Markdown 分栏按可见性合并刷新，切回预览时优先显示最新修订。

**让行号可以追溯。** 对可编辑文件保留从 base 到 draft 的合成变更描述，大小随改动范围增长，避免为每次按键保留整份文本。普通保存发出时固定该修订，另行累计发送后发生的变化。保存成功后，新的基线对应已发送的稿件，只保留发送后的映射。失败时继续以旧基线解释。重新载入、版本无法核对或映射记录越界时，先标为无法精确对应，不能拿当前行号替代磁盘位置。

### 6.3 撤销与多窗口

推荐每个视图保留自己的历史，其他视图的修改只用于映射历史。以一个完整外来事务隔离连续输入分组。保存不清空历史。显式重新载入外部文件形成新的磁盘基线时，要隔离旧历史，防止一次撤销无提示恢复旧文件。Pin 重挂沿用原 viewId 的状态，永久关闭时释放。

**本地实验。** 使用仓库安装的 CodeMirror State 与 Commands，两个 EditorState 以 ChangeSet 同步，接收方设置 `addToHistory(false)` 和 `isolateHistory.of("full")`。基础文本为 `beta`。

| 两视图操作 | A 撤销 | 后续验证 |
| --- | --- | --- |
| A 在开头插入 A，B 在末尾插入 B | 两边均为 `betaB` | A 重做得 `AbetaB`，B 撤销得 `Abeta` |
| A 在开头插入 A，B 将它替换为 B | A 无可撤销修改，两边保持 `Bbeta` | B 撤销恢复 `Abeta` |

这是状态层验证。真实视图中的合并输入、中文 IME、失焦、拖动跨窗、多光标、撤销栈与滚动恢复仍需专门测试。

<a id="transitions"></a>

### 6.4 纯状态转换与副作用执行

M0.1 先提取比较、确认、写入和关闭的决定。M2 再把编辑修订、连接代次及失效核对接入。`FileDocument` 对外仍提供稳定快照和订阅。不要让 React 重新挂载或订阅回调承担写入调度。

```mermaid
flowchart LR
  Intent["用户动作与编辑事务"] --> Queue["单文档事件队列"]
  Check["核对提示与连接变化"] --> Queue
  Queue --> Reduce["纯函数 reduceDocument"]
  Reduce --> State["先提交新状态"]
  State --> Select["派生 UI 与关闭条件"]
  State --> Run["按操作 ID 执行副作用"]
  Run --> IO["文件服务与回执"]
  IO -->|结果事件| Queue
```

```ts
// 返回值只描述下一状态和请求。时间、ID、主机与视图对象不由纯函数创建。
type Transition<S, E> = Readonly<{ state: S, effects: readonly E[] }>
type WritePhase =
  | { kind: "idle" }
  | { kind: "saving" | "verifying", intent: WriteIntent }
type CloseState = { dirty: boolean, write: WritePhase }

function isUnresolved(s: CloseState) {
  return s.dirty || s.write.kind !== "idle"
}
```

- **事件。** 由入口分配文档实例号、连接代次、请求 ID 与必要的修订信息。`EditApplied`、`DiskObserved`、`CompareLoaded`、`OverwriteConfirmed`、`WriteSettled`、`ConnectionReset` 等都经单文档队列处理。不要在状态转换中访问时钟、发网络请求或读取组件引用。
- **状态。** `reduceDocument(state, event)` 只依据输入决定下一状态和操作描述。先原子登记 pending 与待执行操作，再发布快照并调度。无关或重复事件返回原状态和空操作。UI 订阅只读，不能因重绘或重新订阅再次执行操作。
- **执行。** Runner 按文档实例与 operationId 认领操作，持有客户端、计时和取消句柄。发出前复核原目标绑定，失效的未发操作必须明确结算。已发写入即使中断也要保留待核对记录。I/O 结果重新入队，禁止绕过纯函数直接写状态。
- **结果。** 按操作类型处理迟到事件。旧读取可丢弃，有效保存回执即使晚于新输入，也应推进到当时提交的基线并保留新稿。连接切换时旧写只能在原安装上核对，不能仅按路径写入现连接。已送达结果重复到达时不得再次提交或重新触发保存。
- **测试。** 对短事件序列按因果约束枚举，核对每一步的基线、草稿、确认版本和发出写次数。另测 Runner 的重入、解绑、取消、写后断线及回执乱序。有限枚举无法保证所有 I/O 时序都已覆盖。

<a id="saving"></a>

## 7. 比较、保存与断线恢复

### 7.1 覆盖命令必须绑定已确认的版本

复现时以真实 `FileDocument` 加内存 Host 执行两组对照。用户从 v1 编辑，Agent 写出 v2，用户查看 v2，随后 Agent 写出 v3。仅改变是否在覆盖前调用一次 `refresh()`。

| 条件 | 比较窗内容 | 当前实现送出的 expectedVersion | 内存 Host 结果 |
| --- | --- | --- | --- |
| 未轮询 | v2 | v2 | 拒绝，保留 v3 |
| 轮询一次 | v2 | **v3** | 成功，未展示的 v3 被覆盖 |

**M0 的最小改动**是把布尔覆盖语义换为明确版本。比较结果用不可变快照表示，轮询只能标记它过期。打开覆盖确认时立即固定来源、当时呈现的版本与草稿修订。版本变化、确认过程中草稿又变或所属目标变化时，旧确认失效。在等待 client 或异步授权后，不能再从可变的 observed 取版本。没有展开比较时，覆盖也要经过绑定版本的独立确认。

```mermaid
sequenceDiagram
  participant V as 比较视图
  participant D as 共享文档
  participant H as 文件服务
  V->>D: 比较磁盘内容
  D->>H: 读取并确认文件版本
  H-->>D: 内容与版本 v2
  D-->>V: 展示固定快照 v2
  H-->>D: 轮询观察到新版本 v3
  D-->>V: 标记 v2 已过期，保留草稿
  V->>D: 尝试使用旧确认 v2
  D-->>V: 不写入，提示更新比较
  V->>D: 更新比较后确认 v3
  D->>H: 写固定草稿，expectedVersion 为 v3
  alt 磁盘仍为 v3
    H-->>D: 保存成功，新版本 v4
    D-->>V: 推进基线，保留保存期间的新输入
  else 磁盘再次变化
    H-->>D: 冲突及当前文件信息
    D-->>V: 保留草稿，重新提示比较
  end
```

### 7.2 状态转换与关闭条件

读取、写入、脏状态和外部冲突可以同时存在。实现时将写入阶段限定为 `idle / saving / verifying`，另保留 base、draft、observed、compared 和连接状态。界面由这些事实派生，避免用一个枚举遮住保存期间的新输入。

| 事件 | 判断 | 动作 |
| --- | --- | --- |
| 首次打开、重连或重新加载 | 当前实例、读取代次、目标与起始 revision 仍匹配。主动放弃草稿还须有对应的用户确认 | 原子接受文本和格式。期间发生输入再撤销也视作修订已变，保留新稿并要求重新确认 |
| 轮询、工具提示后核对、重开文件时的 syncIdentity | 先验证来源、身份和操作代次。未确认的旧响应不得回退 observed | 干净且空闲时可重读。脏稿、保存中或待核对时只更新外部观察，令旧比较和确认过期 |
| 普通保存 | 有基线、可写、当前未写入 | 捕获当前 revision 的快照与 base.version。检测到外部变化则进入冲突流程 |
| 确认覆盖 | 确认属于当前文档、版本和修订，未被更新观察作废 | 使用确认的版本写入。Host 仍须校验，客户端确认不绕开版本检查 |
| 保存成功 | 回执属于本次写入 | 基线推进到实际提交的快照，更新版本。当前草稿与该快照不同则继续显示未保存 |
| 保存过程中又按保存 | 已有 pending | 同一修订合并。新修订只记录用户明确请求，前次成功后基于新版本处理。失败或冲突时取消排队，不重放覆盖 |
| 冲突、权限变化、文件删除 | 未确认成功 | 保留草稿和可读比较结果。区分无权限、文件缺失和版本变化，禁止自动另建文件 |
| 超时、断线、回执未知 | 可能已落盘 | 进入 verifying，先按原目标查询回执或重新读取。同内容和格式时采用磁盘实际版本，差异时保留草稿交用户判断，无法核对时维持未知 |
| 关闭、退出、应用更新 | 统一通过 `isUnresolved` 判定，回调返回前逐文档复查 | 按第 7.4 节分别处理普通脏稿、保存中和结果未知，不以当前文本等于旧基线为放行依据 |

### 7.3 不丢稿的具体检查

- **重开仍属于观察。** 内存 Host 对照中，重新点击同一文件触发 [syncIdentity](../apps/renderer/src/files/fileDocuments.ts#L108-L136) 也可把覆盖依据改为 v3。它和轮询共用 `DiskObserved`，不能刷新比较内容、授权版本或清除未决写入。
- **采用与重载各自绑定。** [load(true)](../apps/renderer/src/files/fileDocuments.ts#L38-L49) 对照中，已展示 v2 后读回 v3 会直接采用，输入再撤销也会通过字符串相等检查。“采用此版本”绑定所见快照和点击时的草稿 revision，先核对版本。若需要重新读取，返回版本必须相同。“重新加载最新版本”发现新版本时先展示新内容并再次确认。任一操作等待时用户又编辑、切换文件或发起新比较，旧授权立即失效。
- 保留 [Host 实现](../apps/desktop/src/file-io.ts#L68-L94) 的同目标写队列、临时文件、替换前版本复核和编码预算。版本来自文件元数据，不能证明绝对内容等价。外部程序仍可能在最终检查与改名间写入，不承诺跨进程的严格原子条件写。若未来要求更强保护，应单独评估平台能力。
- 继续支持 UTF-8、带 BOM 的 UTF-16 LE/BE 及既有 LF/CRLF 行为。对混合换行要明确归一化提示与测试，不承诺逐行字节保真。未知回执的核对需包含编码、BOM、换行格式和文本。即使当前内容相同，也不能据此断言最后写入者是谁。
- 首轮不自动持久化项目文件正文。正常窗口迁移、重连和取消关闭时保护草稿。进程崩溃后的未保存内容恢复需要另行设计存储、隐私与保留期限。

### 7.4 从最后一个视图到应用更新

实验中，保存发出后撤销到旧基线会出现 `saving = true` 且 `dirty = false`。文档暂时从关闭名单中消失，写入成功后当前内容反而与新基线不同。把 [dirtyFileDocuments 与释放判断](../apps/renderer/src/files/fileDocuments.ts#L143-L169) 收敛到 `isUnresolved`，订阅未决集合及阶段变化。dirty 只负责表示编辑内容是否有差异。

| 当前状态 | 允许的关闭动作 | 必须说明 |
| --- | --- | --- |
| 空闲且有修改 | 保存、明确放弃本地修改、取消 | 放弃仅作用于用户确认的当前修订，期间有新输入则重新确认 |
| saving | 等待完成、取消关闭 | “文件正在保存，取消关闭不会停止写入。”禁用放弃、再次覆盖和重复发写 |
| verifying | 重新核对、复制或导出当前草稿、取消关闭 | “尚未确认磁盘是否已更新。”不得自动重发或以普通“不保存”放行。另行导出也不代表原写入已解决 |
| 空闲且干净 | 重新检查仍无未决操作后释放 | 其他视图仍持有时只关闭当前视图 |

[关闭对话框](../apps/renderer/src/files/FileCloseDialog.tsx#L21-L56)、[孤立视图回收](../apps/renderer/src/files/FileDockInstances.tsx#L37-L47)、[最后视图关闭](../apps/renderer/src/files/FileDockInstances.tsx#L233-L245)、Web 离开提示、应用退出和更新都必须使用同一判定。桌面沿用 [setDirty 数量通道](../apps/desktop/src/file-viewer-ipc.ts#L61-L70) 上报需处理的真实文档数，按实例去重。关闭批次只处理自己实际确认过的文档和修订。演示数据不影响真实退出计数。

<a id="review"></a>

## 8. 差异审阅与变更解释

### 8.1 先标明正在比较什么

| 视图标题 | 两侧内容或来源 | 刷新依据 |
| --- | --- | --- |
| 磁盘 → 我的草稿 | 展示时明确绑定的磁盘快照与当前 draft | 编辑 revision 变化重新计算。磁盘变化标注旧快照，用户可更新 |
| 暂存区 → 磁盘 | `git.diff.get` 的 working | 磁盘版本、仓库变更通知、重新可见或手动刷新 |
| HEAD → 暂存区 | `git.diff.get` 的 staged，空仓库遵循 Git 服务语义 | HEAD、索引或仓库状态变化，不能只观察文件时间 |
| 提交变更 | 已选择的提交 OID、路径及原有 Git 服务对父提交的处理 | 换提交、仓库、路径或读取失败重试 |
| 本轮 Agent 变更 | 工具投影确认的操作及公开净变化 | 依照会话、消息、工具归属与公开字段版本。不能用现有磁盘推算历史 |

首轮文件窗口保留工作区 Diff，并补齐草稿比较的版本和状态。暂存区与提交继续由 Git 面板进入，不要求每个文件窗口承载完整 Git 管理。行号栏默认标记暂存区到磁盘的结果，在本地编辑后跟随事务映射位置，不能将其统计装作未保存修改统计。

### 8.2 一次解析，多个消费者

**Git 数据源。** [GitDiffReadModel](../packages/client-contract/src/git.ts#L69-L77) 含 `binary / truncated / revision`，提交结果使用 OID。保留完整信封直到状态归类，统一解析标准补丁的文件头、hunk、上下文、增删行、无末尾换行、重命名和二进制说明。行号栏、统一与并排视图共同消费同一份不可变解析结果，禁止再对文本做三次独立切分。不要随意移除能解释重命名或模式变化的文件头。

**工具数据源。** [变更提取](../apps/renderer/src/conversation/tools/extractChanges.ts) 继续判断净变化和是否落盘。使用适配器把已公开的工具行传给共享展示层，保留 toolOwnerKey、父调用、操作类型、原始行号、部分失败与未知计数。未执行预览、拒绝、脱敏和省略均不得自行计为已确认修改。选择性提交仍使用其原来的执行语义，展示层无权把不完整片段送入提交。

**草稿比较。** 输入是固定磁盘快照与当前 draft，另保留共同基线用于解释双方修改。日常审阅先保证版本和原文可信。交互式替换按[第 8.4 节](#merge)验证，超出计算预算或缺少可靠上下文时仍提供带版本的只读对照。任何派生结果须同时匹配文档实例、磁盘版本与草稿修订。

| 结果 | 呈现与动作 |
| --- | --- |
| 完整且有改动 | 显示来源、完整计数和可导航行。统一与并排切换保留对应 hunk |
| 确认无改动 | 明确显示当前基线下无差异。未跟踪文件、仅重命名和权限变更单独解释 |
| 部分 / 被截断 | 标明仅展示部分。计数用“已显示”或可信独立总计，无法判断则标未知。保留原始来源 |
| 二进制 | 说明无文本差异，按权限提供当前文件预览。禁止宣称工作树干净 |
| 超过读取或解析上限 | 显示原因与可行入口。进程输出超限时按失败处理，保留全局进程上限 |
| 失败 / 仓库不可用 / 无权限 | 保留可重试状态。旧结果如仍显示必须标为过期。禁止显示为零变更 |

<a id="git-budget"></a>

**M0.2 统一为补丁 stdout 的字节硬上限。** [进程执行器](../apps/desktop/src/git-process.ts#L152-L175) 按字节限制输出。[工作区](../apps/desktop/src/git-service.ts#L788-L795) 和 [提交补丁](../apps/desktop/src/git-service.ts#L968-L974) 当前让进程多收一个字节，成功后再以字符串长度裁剪。令 L = 2,097,152 字节（2 MiB）。使用真实 HostProcessRunner 和受控 UTF-8 输出，复核了如下边界。

| stdout 输入 | 当前结果 | M0.2 目标 |
| --- | --- | --- |
| ASCII，L 字节 | 完整 | 完整 |
| ASCII，L + 1 字节 | truncated 为真 | 差异过大 |
| 含一个中文字符，共 L + 1 字节 | 字符串长度为 L − 1，显示完整 | 差异过大 |
| 两类输入，L + 2 字节 | 进程抛出 overflow | 差异过大 |

- 两类只读补丁命令将 stdout 上限设为 L。进程层区分 stdout 与 stderr 溢出。仅在确认补丁正文超限时，由 Host 返回明确原因。stderr 溢出、取消、超时、权限错误保持各自语义。不能从本地化报错文本推断类型，也不能提高全局上限。
- 当前 [ClientError](../packages/client-contract/src/operations.ts#L1198-L1228) 只有 code 与 message。建议保留原通用错误码与可读消息，新增可选的 `reason?: "diffTooLarge"`，只在确认 stdout 超限时设置。同步核对 [Git 错误映射](../apps/desktop/src/git-service.ts#L203-L225)、Facade、Desktop、Web 和远端返回路径。新端读取原因字段，旧端仍可显示 message。若中间层剥离详情，退回可见的通用失败，不解析错误文案。用新旧 Host 与客户端交叉验证。
- 旧 Host 的 `truncated` 仍展示为部分结果，通用错误按失败显示。超限进程的残片不作合法补丁。如后续确需前缀，单独实现只读软截断，验证 UTF-8 边界、末行、未完 hunk、退出原因及部分计数。
- [文件窗模式](../apps/renderer/src/files/FilePane.tsx#L75-L111) 由结构化结果决定。模式或权限变化、纯重命名、二进制、截断、过大及失败都应有可发现的审阅入口。删除对 `additions || deletions` 的依赖，检查 `!editable` 分支是否遮蔽非文本状态。未确认结果前不闪回源码，刷新失败保留原视图、过期标记及重试入口。

### 8.3 刷新与渲染预算

- 短期请求按目标、工作区、仓库、仓库相对路径、来源与失效代次合并。结果以 Git revision 或 OID 区分。沿用 [Git 仓库订阅](../apps/renderer/src/git/useGitRepository.ts) 和子目录前缀转换，确保仅暂存或取消暂存时也能刷新。
- 把“同一结果多处展示”与“对同一文件重复查询”分别计数。只保留可见消费所需行和有界缓存。GitPatch 可借用 [Changes 的分块展示](../apps/renderer/src/conversation/ChangesPanel.tsx#L139-L161)。大补丁避免一次创建全部行节点。
- 语法着色按原代码位置或连续上下文请求，旧侧和新侧分开处理，行号与符号不送入语法引擎。删除与重命名用各自路径。缺上下文或超预算时保持行号、原文、可复制和增删底色。复制及统计永远使用原始数据。

<a id="merge"></a>

### 8.4 文件窗口的逐块冲突审阅

**M3.1 首轮必做**是可信的磁盘快照、可编辑草稿、明确的对照版本与安全保存。Git 面板、工具卡和对话时间线继续用轻量行组件，[TurnDiffCard](../apps/renderer/src/conversation/TurnDiffCard.tsx) 继续负责摘要与导航。只在用户主动打开文件冲突比较时，按需加载双栏原型。依赖准入取决于下面的验证结果。

#### 一次会误伤相邻修改的实验

使用 `@codemirror/merge` 6.13.0、项目现有 CM6 依赖和 jsdom 双栏视图。两端各有相同的上下文行。

| 内容 | 第 1 行 | 第 2 行 |
| --- | --- | --- |
| 共同基线 | `a = 1` | `b = 1` |
| 磁盘快照 | `a = 2` | `b = 1` |
| 当前草稿 | `a = 1` | `b = 2` |
| 保留双方独立修改的目标 | `a = 2` | `b = 2` |

分别比较基线与两侧，各只改一行。直接比较磁盘与草稿，[MergeView](https://github.com/codemirror/merge/blob/main/src/mergeview.ts) 把两行合成一个 `precise = true` 的块。执行 A → B 后，草稿变成 `a = 2`、`b = 1`，撤销可恢复。差异计算精确并不保证整块替换能保留双方修改。磁盘也可能由终端或其他编辑器改动，除非来源可证，界面统一称“磁盘”。

#### 双栏原型的准入条件

1. **A 侧固定**为用户正在看的只读磁盘快照，B 侧必须接入既有文档和编辑历史。应用一块只能派发一次可撤销的草稿事务，不能另建永久缓冲或直接写盘。使用自有动作或事务拦截，避免内置按钮绕过确认。
2. **动作按后果命名。** “用此磁盘块替换右侧”先突出将被替换的行和本地改动，覆盖双方相邻修改时要求明确确认。“保留草稿”只记录本次审阅决定，不改 base、磁盘或已确认版本。块操作未解决的部分不得自动授权全文覆盖。
3. **点击前再验证**文档实例、比较视图、磁盘快照版本、当前草稿 revision 和块范围。另一个窗口编辑、外部版本变化、旧比较重算或回执切换基线时废弃旧块操作。保存仍按第 7 节显式确认，变更后的文件仍以 Host 条件写为准。
4. **保留退路。** [差异算法](https://github.com/codemirror/merge/blob/main/src/diff.ts) 在建视图和更新路径中有同步计算。分别测长单行、巨型块、大量小块、输入到绘制和取消延迟。限制输入、耗时和单块替换范围。近似结果、超预算及无法证明范围的块禁用一键替换，回到只读对照。需要后台计算时先测原型再决定 Worker 范围。
5. **验证跨窗。** 该版本 MergeView 没有顶层 setRoot，两个子 EditorView 各自有。验证主题、中文 IME、键盘、跨窗迁移、撤销、焦点与销毁。必要时从原缓冲重建比较视图。暂不依赖统一视图按钮的文案，[unifiedMergeView](https://github.com/codemirror/merge/blob/main/src/unified.ts) 的 acceptChunk 在实验中更新组件原文副本，rejectChunk 才把原文写回可编辑侧。

#### M3.1b 验证三方判定，自动合并另行验收

原型需要验证 base → 磁盘、base → 草稿两条变更，均落在共同基线坐标。用上面的两行样例证明可以区分双方独立修改，即使双栏只显示一个块。无法判定时标明整块替换影响，禁止把它推荐为安全合并。

后续若启用自动合并，对互不重叠且映射可证的修改先生成建议，用户确认后一次写入草稿。相同修改只保留一次。相交、同点插入、删除与编辑交叠、缺失基线或近似结果留给用户。没有共同基线时只允许人工对照。自动分析的输出同样携带三份输入身份，任一变化都要重算。**本轮以相邻两行反例验证原型，不承诺自动三方合并。**

<a id="context"></a>

## 9. 选区加入对话

**已确认。** 对有未保存改动的文档，选区浮条及 `Ctrl / Cmd + Shift + L` 必须进入同一个选择界面，不得执行默认保存、发送或直接取其中一项。菜单中展示目的对话、文件与选中行范围。Esc 或点击外部取消，焦点回到编辑器。

| 选项 | 建议说明 | 写入目标对话草稿的内容 |
| --- | --- | --- |
| **引用磁盘位置** | “按磁盘文件定位，不包含未保存文字。文件以后仍可能变化。” | 文件胶囊和经确认的磁盘行号。保留现有相对 / 绝对路径选择规则 |
| **附上当前选区** | “把眼前选中的文字加入对话草稿，源文件保持原样。” | 固定选区的实际内容、显示用文件名和选区范围。明确是此刻的片段，不能退化为重新读取路径 |
| 取消 | 保持原状 | 不插入、不保存、不发送 |

### 9.1 行号不能直接照搬

用基线到草稿的变更描述映射选区。选区前插入两行，草稿 L12–L15 可证明来自磁盘 L10–L13 时，菜单要显示实际引用的 L10–L13。选择从一行中间到另一行中间时，位置引用按行解释，原文选项只包含真实选择的字符。

若选区含纯新增内容、跨越无法对应的修改、已知磁盘版本变化、文件缺失或无法重新确认，则仍展示两个选项，解释为何当前不能精确引用。可让用户在只读磁盘内容里重新选定范围，或明确选择仅引用文件并移除行号。不得凭相同行号猜测，不得自动切换为发送原文。首轮单选区沿用现有交互。多选区尚不能无损表达时应提示用户选择一个连续片段。

**精准映射的判据。** 先核对磁盘仍是原基线，再用合成变更描述反向定位。只有完整覆盖选区的正文能映射到原文件中连续且未改动的同一段，才可直接提供起止行。左右边界有插入时按选择的实际字符确定归属。仅比较首尾位置会漏掉选区内部的插入和删除，必须同时检查中间区间。映射结果不明确时沿用上面的重新选取流程。

### 9.2 一次操作的边界

1. 打开选择界面时固定文档身份、草稿 revision、选区偏移、磁盘基线、目标执行环境和目标对话草稿身份。选择变化或原文档已编辑时要求重新确认。已知磁盘变化只影响位置引用，已确认的选区快照不跟随磁盘更新。
2. **引用路径**适用既有 [FileViewerActions](../apps/renderer/src/files/fileActions.ts) 和项目路径处理。跨项目仅在同一目标且有授权时使用可定位的绝对路径。跨目标禁止把远端路径转成本机路径。点击时核对磁盘版本，明确这是可变化的地址，不保证未来读取历史版本。
3. **附上文字**走 [Composer 受保护粘贴](../apps/renderer/src/composer/secretPaste.ts) 和 [大段文本处理](../apps/renderer/src/composer/ChipComposer.tsx#L1571-L1671) 的同等检查。复用已有富文本粘贴胶囊，不拼接可执行命令，不绕过锁芯片。敏感值无法安全处理时阻止插入并保留选择，不以普通文本兜底。超过限制时提示缩小选区，未经新的明确选择不得创建会话文件或上传。
4. 异步检测完成后复核目的对话、工作区、目标、授权、编辑器实例和插入点。切换对话或目的草稿已经失效则取消，禁止投到新焦点。实际插入成功后才提示成功。防止快捷键重复触发产生两个胶囊。
5. 按现有[草稿净化](../apps/renderer/src/composer/draftSanitize.ts)处理可持久化表示。选区中间态只在内存短暂持有，不进入 Dock、诊断、日志或公共缓存。菜单本身不触发文件保存、模型请求或对话提交。

**干净文件的建议默认值。** 保留原有位置引用快捷路径，并在菜单提供附上原文。若磁盘已经变化、保存未确认或引用映射失去可信度，进入上述显式选择。整文件拖拽和“添加文件”仍表示文件引用，不因选区能力新增而自动附上正文。

<a id="selection-payload"></a>

### 9.3 插入请求、胶囊与模型实际收到的内容

建议将 [FileViewerActions.addContext](../apps/renderer/src/files/fileActions.ts#L11-L13) 从同步无返回值改为异步请求。Renderer 中使用互斥的两种输入，目的草稿身份由调用方捕获，Composer 在实际落入时复查。下面的 owner 表示当前目标、会话与草稿实例共同确定的令牌，不暴露给模型。

```ts
type LineRange = readonly [first: number, last: number]
type ContextInsert =
  | { kind: "location", owner: string, path: string, label: string, lines?: LineRange }
  | { kind: "selection", owner: string, name: string, lines: LineRange,
      text: string, revision: number, source: "draft" | "disk" }
type InsertOutcome = "inserted" | "cancelled" | "blocked" | "failed"
type AddContext = (request: ContextInsert) => Promise<InsertOutcome>
```

- **location** 沿用文件胶囊和经核对的可选磁盘行号。一次插入同时落下两者，失败不能留下半个引用。**selection** 复用一个可折叠的 [paste 原子](../packages/studio-protocol/src/contracts/conversation.ts#L19)，将用户确认的最小来源头、换行和选区内容一起纳入受保护的 RichText。源文件名按单行文本处理，范围明确来自草稿或磁盘。默认不包含绝对路径、内部 ID 或隐式文件引用。
- **序列化示例。** 对未保存的 `solve.m` 两行选区，模型收到的片段正文如下。首行是说明，之后只含真实选区内容。保留原始缩进和换行，不扩大到未选中的整行。不额外拼接 Markdown 围栏或命令。若用户选择包装，仍由现有 [Runtime 格式化器](https://github.com/can1357/oh-my-pi/blob/e3b95344b3f24c7bbe42c9e482b05419cd337a00/packages/coding-agent/src/atoms/format.ts#L302-L305) 负责包装。

```text
草稿选区 · solve.m · L6–L7
a = 1
b = 2
```

- **显示与恢复。** 允许用文件名与范围作标签，但 [草稿清理](../apps/renderer/src/composer/draftSanitize.ts#L109-L114) 和 [胶囊恢复](../apps/renderer/src/composer/richTextAdapter.ts#L42-L50) 不保证保留额外显示字段，因此不能只写 label。来源头与内容一起检查敏感值，临时秘密仍由锁芯片和净化策略处理。草稿恢复、复制和重发不得恢复应被移除的秘密。编辑已附上的文字时同步标注“已编辑”或取消精确来源声明。
- **结果语义。** 目标草稿确认插入成功才返回 inserted。主动取消或目标失效返回 cancelled，策略、权限或内容限制返回 blocked，检测与插入异常返回 failed。失败可给出本地化说明，绝不自动换成另一路径。预览入口、快捷键、浮条与测试替身均接入同一返回契约。

<a id="resources"></a>

## 10. 读取、预览与资源预算

### 10.1 沿用已有文件契约

[工作区文件](../packages/client-contract/src/files.ts) 与 [系统文件](../packages/client-contract/src/system-files.ts) 共用编码、分块和版本写入语义。M0–M3 优先使用现有 query、command 与回执。引擎选择、窗口生命周期、选区提示和草稿修订都属于 Renderer。新增 Host 对外字段时按 client-contract 实际归属处理，不能把客户端内部模型塞进上游 Runtime。

| 操作 | 调度与版本策略 | 取消与失败 |
| --- | --- | --- |
| `workspace.paths.resolve`、`*.file.inspect` | 保持 normal。合并同键在途请求，点击操作优先于后台预探测 | 连接切换后废弃旧结果。读取失败不缓存为路径不存在 |
| `workspace.file.readText`、`fs.file.readText` | 修正为 bulk。文本上限仍为 8 MiB。按完整信封的编码字节验证传输上限 | 先停止排队，再尽可能中止已发读取。旧端无法实际取消时仍阻止迟到结果写回 |
| `workspace.file.readChunk`、`fs.file.readChunk` | 修正为 bulk。版本固定，每次最多 512 KiB，按照实际返回的 bytes 推进 | 每次取下一块前核对取消与版本。提前返回 0 字节且未到文件尾视为读取失败 |
| `git.diff.get` 和提交补丁 | 按仓库和可见需求去重。是否进入 bulk 以并发压力实测决定 | 与可见视图关联。终止命令、截断和读取失败需可区分 |
| `workspace.file.writeText`、`fs.file.writeText` | 继续作为有回执的写命令。保留 expectedVersion 和编码字段 | 写入发出后切换窗口不代表撤销。回执未知先核对，不套用读操作自动重试 |

[当前远程传输](../apps/desktop/src/remote/traffic.ts#L6-L36) 帧上限 16 MiB，bulk 有 4 个专用并发槽位。64 KiB 协商切片与控制请求预留本来就适用于普通大响应。M0.3 修正分流，获得 bulk 专用调度和读取消处理。不要把已经存在的切片收益重复计入。

**M0–M3 超帧行为。** 切片发生在完整信封编码之后。用 8 MiB 合成正文调用实际 wireFrame，单字母 ASCII 可通过，同长双引号或 U+0001 经 JSON 转义后分别超过 16 MiB 或达到约 48 MiB，均被拒绝。文件编辑上限与实际传输预算分别判断。读取超限时给出可理解的原因，按能力提供下载原件或外部打开。保存超限时保留草稿，提供复制或导出当前内容，不能让“下载磁盘原件”冒充备份草稿。明确未发的写入可直接报告失败，可能已发的仍进入 verifying。禁止截短写入、抬高通道上限或在首轮假定分段编辑可用。分段只读留给 M4。

<a id="cancellation"></a>

#### M0.3 取消链路与兼容范围

| 层次 | 现有事实 | 本轮动作 |
| --- | --- | --- |
| Renderer | [StudioClient.query](../packages/client/src/studio-client.ts#L143-L154) 已支持 AbortSignal。[fileBackend](../apps/renderer/src/files/fileBackend.ts#L18-L21) 查询只传了两个参数 | 为文本、分块和相关读取传入信号。共享请求只在最后一名消费者退出后取消，单视图隐藏不能取消其他视图仍需的读取 |
| Electron 与远端 | [DesktopTransport](../packages/transport-desktop/src/desktop-transport.ts#L34-L50) 已以 readId / cancelQuery 桥接信号。[本机 IPC](../apps/desktop/src/ipc.ts#L411-L421)、[远程适配](../apps/renderer/src/workspaces/remoteTransport.ts#L60)、[远端 IPC](../apps/desktop/src/remote/ipc.ts#L175-L180) 都有入口 | 复用已有协议和发送者校验，确保客户端、preload 与实际路由一致。旧 preload 允许原请求完成，拒收失效结果 |
| Host 文件服务 | [Facade](../packages/host-client-api/src/facade.ts#L332-L351) 可向下转交，[WorkspaceFacade](../packages/host-client-api/src/facade/workspace.ts#L95) 尚未接收。[文件读取](../apps/desktop/src/file-io.ts#L30-L65) 也缺少信号 | 向工作区与系统文件读取透传，在打开前、可中止读取及下一块前检查。释放句柄。不能承诺瞬间停止已进入操作系统的单次 I/O |
| 资源与 Web | [FileResources](../apps/desktop/src/file-resources.ts#L39-L52) 在分块前后检查信号，尚未传入中间查询。[浏览器](../packages/transport-web/src/browser-client.ts#L93-L104) 可取消请求，[服务端查询](../packages/transport-web/src/server.ts#L267) 仍有传递缺口 | 租约和消费者取消都要停止续取。Web 客户端断开时检查服务端是否真正观察到取消，未贯通处明确降级。M4 的 Range 协商独立验收 |

分别测试桌面 `host.call`、带 contextId 的 query 与根 query。验证[远端读取消](../apps/desktop/src/remote/wire.ts#L220-L240) 在正确通道生效。区分不再渲染、取消排队、停止续取、服务观察到信号和实际 I/O 结束。旧端只具备前几项时记录真实边界。不可提前释放仍在对端执行的槽位。写命令不使用读取消语义。文件预取让路于当前可见文档和对话正文回读。

### 10.2 各格式继续使用专用实现

| 内容 | 复用 | 重点改动与降级 |
| --- | --- | --- |
| 普通代码、日志、配置 | CodeMirror、受控结构化编辑器、[日志显示扩展](../apps/renderer/src/files/logDisplay.ts) | 同一份语言决策，日志的显示映射与源文本分开。配置表单的固定语言与校验继续由业务决定 |
| Markdown | [ContentView](../apps/renderer/src/content/ContentView.tsx)、[块扫描](../apps/renderer/src/content/blockScanner.ts#L74-L100)、[渲染树复用](../apps/renderer/src/content/blockParser.ts#L131-L146) | 保留 file-preview 策略、相对链接、锚点和分栏滚动。合并高频预览刷新，延迟时标出正在更新，预览失败可回源码 |
| CSV / TSV | 同一份文本缓冲和表格 Worker | 预览明确来自草稿还是磁盘。草稿解析失败不能悄悄改看旧磁盘文件。恢复源码后必须保留原文 |
| XLSX 等工作簿 | [SpreadsheetPane](../apps/renderer/src/files/SpreadsheetPane.tsx)、[Worker](../apps/renderer/src/files/spreadsheet.worker.ts) | 现有网格虚拟化仍需整体载入工作簿。分开测输入体积、解包后内存、单元格可见范围和复制预算。超限时停止并给出下载入口 |
| PDF、Office | [PDF.js 查看器](../apps/renderer/src/files/PdfPane.tsx)、[可选转换组件](../apps/desktop/src/office-component.ts) | 保持按需加载、页码、密码和组件可用性提示。转换缓存按来源、文件版本及引擎版本失效 |
| 图片、音视频 | [ImagePane](../apps/renderer/src/files/ImagePane.tsx)、原生媒体和[资源租约](../apps/desktop/src/file-resources.ts) | 保留标注、导出副本、播放位置和取消。媒体不能因同名不同目标而复用旧 URL |
| 文件浏览器快速查看 | [现有 peek](../apps/renderer/src/fileBrowser/fileBrowserSource.ts#L85-L99) | 继续以 16 KiB、40 行作轻量预览，显示内容不完整。首包处理与正式打开共用编码原则，不能为预览整篇读取 |

### 10.3 M4 的两个独立增强

**大文本分段只读。** 沿用 8 MiB 完整编辑边界。超过上限时先检查文件类型和首块编码。可确认是文本则按版本连续解码，缓存有界块和稀疏行索引。跨块保留 UTF-8 残字节、UTF-16 字节对、代理对与 CRLF。随机跳转从可验证的解码检查点开始，尚未建立索引的区域显示进度。长单行分段显示但不发明新行号。局部搜索、局部复制和局部计数标明范围。版本变化时作废全部旧块，禁止拼接两个版本。能力不足时仍可下载或外部打开。

**Web 与桌面资源。** 复用 [桌面 Range 语义](../apps/desktop/src/file-resources.ts#L74-L100)，在 Web 端保持每次请求授权和流中撤销检查。验证普通 GET、合法单段 Range、无效范围、空文件、中途取消和版本变化。完整、局部和非法范围分别返回适用的 200、206 和 416。跨请求必须能确认同一来源与版本，失效就重新建立读取。新旧 Web 服务协商不足时保持顺序访问，不假装支持跳读。Desktop 的租约 ID、路径或 URL 都不能作为跨用户授权。

<a id="delivery"></a>

## 11. 分阶段施工、兼容与回退

### 11.1 施工顺序

每个切片先写失败样例，再替换相应入口。M0 可独立发布。M1 复用 M0 的安装识别条件，M2 接续同一个状态机。M3 的选区与比较使用 M2 的版本和事务，不另建文档写入通道。M4、编辑态 Shiki 装饰、自动三方合并和额外语言包均不阻塞首轮。

| 切片 | 改动范围 | 最小验收与退出条件 |
| --- | --- | --- |
| M0.1 覆盖保护与纯状态转换 | `FileDocument`、reducer、Runner、确认与释放 | 覆盖、采用、重开、乱序、保存中撤销、最后关闭与更新共用未决判定。完成 A01–A04、A20 |
| M0.1b 安装绑定 | 目标连接、恢复描述和待核对操作 | 可区分正常重启、安装变化和未核实来源。缺少稳定绑定时安全降级，先验证 A17 的连接场景 |
| M0.2 补丁字节边界 | Git 进程、服务、文件窗口 | 工作区与提交执行同一字节上限。失败、过大、部分、二进制与元信息变化可见。完成 A11、A22 |
| M0.3 分流、取消与基线 | 文件读取、WorkspaceFacade、现有 IPC 与远程通道 | 三类信封与新旧端验证。记录取消深度、控制排队和当前 4 秒轮询流量。完成 A15、A23 |
| M1.1 元数据和路径 | 目录、解析、链接、Explorer、批注与会话资源 | 先测生产依赖与首屏增量，再决定是否生成轻量目录。重跑扩展名和路径负例，受限来源不增加探测 |
| M1.2 手动语言与关联 | 文件头、状态栏、偏好、语言适配器 | 手动、关联、移除、恢复自动、跨项目、加载失败和只读着色均可验证。编辑态 Shiki 装饰独立评估。完成 A06–A08、A14 |
| M2.1 文档与视图 | 文档持有、编辑绑定、Dock 迁移 | 一份文档一个写入协调者。双视图增量传播、选区、IME、撤销、独立窗口与最后关闭通过 |
| M2.2 变更协调与生命周期 | 目标级事件订阅、连接重置、资源释放 | 按目标合并调度，无事件外部写仍能发现。视图释放后无孤立活跃轮询，未知保存可继续核对。完成 A05、A17、A19 |
| M3.1 审阅与比较 | Git 结构化解析、共享行、版本化草稿对照 | 五类来源可辨，替换重复扫描器。当前比较始终可回退到只读磁盘快照。完成 A10、A11 |
| M3.1b 交互式比较原型 | 按需双栏、共享事务、旧块失效与三方判定实验 | 以 A21 决定是否启用，记录采用或暂缓的理由。原型未通过则关闭交互入口，保留可靠对照。自动合并不随原型启用 |
| M3.2 位置和原文 | 文件动作、受保护的粘贴胶囊、范围导航 | 两种明确选择与取消，插入回执、模型正文、草稿恢复及重发均验证。完成 A12、A13、A24 和首轮联合验收 |
| M4.1 / M4.2 | 分段文本、Web Range 与专用预览预算 | 各自依据基准决定发版，任何一项失败不阻塞首轮正确性与语言功能 |
| 独立后续 | 额外语言包 | 以未覆盖的真实需求另立方案，评估分发、兼容、安装失败、卸载和回滚。首轮不暴露占位安装入口 |

#### 每个交互切片同步交付预览与双语

每项变更使用同一组组件接入真实与演示来源。在 [filesPreview](../apps/renderer/src/preview/filesPreview.ts) 增加可控样例，通过 [文件查看器验收页](../apps/renderer/src/test/file-viewer-harness.tsx) 和 `file-viewer-harness.html?preview=1` 切换。手动模拟只能用于展示和回归界面，不能替代真实服务与断线测试。

| 阶段 | 必备 fixture 或验收操作 |
| --- | --- |
| M0.1、M0.2 | 比较 v2 后推进 v3、保存中撤销、回执未知、超限、二进制和只有权限变化 |
| M1.2 | 多种候选、项目关联、语法延迟与失败、仅只读着色、窄窗及键盘焦点 |
| M2 | 两视图、多次事件、隐藏恢复、模拟不相同的安装绑定。演示规则和真实偏好隔离 |
| M3.1 | 截断补丁、只读降级、相邻独立修改、比较过期。原型未启用时不能展示空按钮 |
| M3.2 | 有效磁盘范围、仅草稿新增、模拟检测受阻、目的草稿切换和实际插入预览 |

每个切片交付同页 `zh → en → zh`、亮暗主题、可访问名称、失败提示、菜单项与关闭确认文案。切换时保留未保存正文、目的对话和焦点。演示数据不透传至真实文件服务或实际发送链路。

### 11.2 迁移与删除旧逻辑

1. **读取兼容。** 保留旧 `FilePanelDescriptor` 的 `line / column / mode / fragment`。新增范围终点可选，旧布局按起点恢复。Pin、浮窗与工作区共享继续复用 [Dock 模型](../apps/renderer/src/dock/model.ts)。旧描述没有版本时重新检查，不从布局恢复写权限。
2. **偏好扩展。** 不改动 `omp.file-viewer.scope` 和 `omp.file-viewer.editor`。新建独立版本化关联偏好，兼容缺失、未来未知语言和无法存储。删除关联不影响源码与现有窗口布局。
3. **单写入者。** 先在只读计算对照新旧语言结果和 Git 标记。编辑接入按文档分组，所有视图使用同一个实现。若在运行中切换实现，已打开的脏文档保持原实现直到正常关闭或明确迁移，禁止两套文档模型同时写入。
4. **按入口收敛。** 文件窗口、批注、会话资源、工具路径和 Git 分别切入新规则。确认所有消费者已迁移后删除旧语法别名、临时对照计数、重复解析和死分支。产品专属的内容策略、语法限制和敏感标识继续保留。
5. **文档同步。** 实施阶段更新 [功能索引](feature-index.md)、[文件查看器](../docs/file-viewer.md)、[文件浏览器](../docs/file-browser.md) 与 [Git 工作台](../docs/git-workbench.md)。验证完成后才将实际交付的架构与验收记录移至 docs/architecture。

### 11.3 回退策略

| 触发条件 | 回退动作 | 必须保留 |
| --- | --- | --- |
| 语法加载失败、首屏包体明显增加 | 停用有问题的加载器或装饰，回到普通源码显示 | 真实格式、用户偏好、选区、正文与草稿 |
| 共享编辑出现偏移、递归事务或历史串写 | 停止新文档接入，已有脏稿保留当前唯一持有者，先导出或显式保存后再回退实现 | M0 的覆盖保护、待核对写入、旧布局可读 |
| 事件风暴、检查漏发或连接异常 | 降低预取，回到同一协调器内按目标限速的定期检查，停止异常订阅 | 外部版本核对、可见性与关闭联锁，禁止新旧计时器双跑 |
| 交互比较卡顿、错块或跨窗历史失效 | 停用块替换并回到固定只读快照，原草稿继续编辑 | 已输入内容、撤销历史、比较过期提醒和显式保存 |
| Diff 解析结果不同或预算超标 | 回到有限的原始补丁只读展示，明确未解析或不完整 | 失败、来源和截断提示，不显示错误总数 |
| 读取拥塞或旧端不支持取消 | 关闭预取，限制并发，恢复已验证的顺序读取 | 控制请求优先、目标隔离、版本一致与草稿安全 |
| 引用无法安全插入 | 取消插入并给出可重试原因，让用户回到选择界面 | 保留原选区和原对话草稿，不自动改成另一种行为 |

<a id="performance"></a>

## 12. 性能基线与观测

### 12.1 已做的局部实验

在 Node 24.13.0、CodeMirror State 6.7.1 上，用 32 字节 ASCII 行构造不同体积的文本。每组先预热 4 次，再在不同位置插入单个字符 20 次。按排序后的第 10 和第 19 个值记录 p50、p95。两种双视图策略的最终正文均相同。

| 初始文本 | 单视图转全文 p50 | 双视图整篇替换 p50 / p95 | 双视图传 ChangeSet p50 / p95 |
| --- | ---: | ---: | ---: |
| 64 KiB | 0.15 ms | 0.46 / 0.97 ms | 0.06 / 0.09 ms |
| 1 MiB | 1.11 ms | 5.19 / 9.33 ms | 0.03 / 0.06 ms |
| 4 MiB | 4.44 ms | 19.51 / 37.03 ms | 0.02 / 0.08 ms |
| 7.5 MiB | 7.57 ms | 41.62 / 51.86 ms | 0.02 / 0.03 ms |

该实验测量状态更新，不含真实视图、语法、布局、React、输入法、磁盘和网络，不能据此推算整机提速倍数。在 `alpha\nbeta\ngamma\n` 开头插入 `// x\n`，另一视图原偏移 6 的光标在整篇替换后到达 0，传递增量后到达 11。

Markdown 另取 38,770 字符、480 块的重复结构文档。在偏移 10,000 插入单字符，原位复用 125 个块对象、478 棵渲染树。末尾追加可复用 480 棵树。测试证明中间编辑仍可能复用渲染结果，无法说明整篇扫描、布局或长文分栏已经足够快。保留原引擎，先测真实输入。

### 12.2 M0 需要建立的基线

沿用 [文件窗口验收页](../apps/renderer/file-viewer-harness.html)、[浏览器验收页](../apps/renderer/file-browser-harness.html)、[Renderer 资源计数](../apps/renderer/src/rendererResources.ts) 和[现有性能维护方法](../docs/performance.md)。生产包至少测一次，开发态仅用于定位。记录 commit、平台、构建方式、硬件、屏幕刷新率、语言、缓存冷热、媒体类型、样本大小、网络往返和可见视图数。

下表数值是**建议评审目标**。它们尚未通过真实生产构建验证。M0 先用同机同数据测当前版本，再确认目标。正确性要求不因基准结果放宽。

| 指标 | 采样口径 | 初始目标 |
| --- | --- | --- |
| 首次可读 | 点击到首屏有正文并可滚动。语言加载另记结束时刻 | 64 KiB 和 1 MiB 本地热开 p95 相对基线退化不超过 10%。首屏不等全部语法与 Git |
| 输入到绘制 | 当前视图按键至下一次呈现，双视图另记同步落地 | 本机 1 MiB 双视图 p95 ≤ 32 ms，4 MiB p95 ≤ 50 ms。7.5 MiB 对比基线报告长帧及峰值 |
| 编辑开销 | 统计常规文本输入的全文物化、整篇镜像与 Git 请求次数 | 无全文消费者的常规编辑路径中三项均为 0。IME 与显式保存单列 |
| 语法与能力 | 记录语言决策、真正加载、降级原因、取消和过期结果 | 首屏无全量引擎加载，快速切换后错误着色回写为 0，失败不循环重试 |
| 差异 | 统计同一结果解析次数、首屏可读时间、行节点与缓存 | 同一有效 Git 结果只解析一次。大补丁采用有界行展示，同一版本在途读取去重 |
| 远程响应 | 同时进行 4 个大读取、对话回读和控制操作 | 控制请求仍有预留，不等待整份文件发送。记录本机排队与网络时间，控制排队 p95 建议 ≤ 100 ms |
| 文件核对 | 同目标 10 份可见文件，分别测安静、连续写入、无事件外部修改、双视图与恢复可见 | 记录每分钟 inspect 数、合并数、峰值并发、末次提示到发现的 p95、无事件最坏延迟。最后一次变化得到核对，无跨目标串用 |
| 取消 | 排队、已发、分块中、最后一个订阅者退出四种时点 | 分开记录本地停止、服务端观察、最后块到达与槽位释放。记录旧端降级，不能只凭 UI 不再显示就判定底层停止 |
| 交互比较原型 | 记录大小、块数、最大单块、计算耗时、输入到绘制、峰值内存和撤销 | 旧版本误应用为 0。超预算转只读，真实跨窗和中文 IME 未通过不得默认启用 |
| 隐藏与释放 | 连续打开、隐藏、恢复、关闭 20 轮，任务结束后观察 | 无可见视图时轮询停止。最后干净视图关闭后活动文档、文件专用 Worker 与租约回到基线，共享池遵守上限 |
| 包体与内存 | 比较首屏压缩体积、语言分包、文本与派生结果持有字节 | 新增主包体积须有归因。禁止将全部语言实现打入入口，禁止以回收脏稿满足预算 |

**流量对照。** 10 份持续可见的干净文档，假定无事件、每份独立检查且没有阻塞，4 秒、15 秒和 30 秒周期分别约为每分钟 150、40 和 20 次。它们是算术参考，实际请求还包括精确核对、重新获焦和重试。把 SSH 请求下降与无事件外部修改的发现延迟放在一起报告，再确定默认周期。

**采样矩阵。** 文本用 64 KiB、1 MiB、4 MiB、7.5 MiB、8 MiB 边界及超限样本，分别测短行、长单行、中文、混合 Unicode 和高转义占比。至少覆盖单视图、双视图、分栏与隐藏标签。文件打开每组建议 5 次预热、30 次正式观测，输入每组至少 200 次事件，冷启动单独统计。给出样本数、中位数、p95、失败数及最差样本原因。远端另测断线、延时和快速切换，避免把 RTT 与 Renderer 卡顿混在一起。

**新计数建议。** 活动文档数、脏稿数、未核对写入数、当前视图数、全文物化次数、检查合并与补查次数、比较失效次数、读取队列及取消结果、文件资源租约、解析耗时、结果复用和降级原因。只采集数量、时间与有限类别。禁止上传正文、选区、完整路径、秘密、仓库标识和持久文件 ID。

<a id="acceptance"></a>

## 13. 联合验收清单

### 13.1 首轮必须通过

| ID | 场景与输入 | 通过条件 |
| --- | --- | --- |
| A01 | 打开 v1、编辑、比较 v2、轮询到 v3，旧确认覆盖 | 本地阻止陈旧确认。跳过轮询时 Host 拒绝 v2。更新比较并明确确认 v3 后才可按此版本写入 |
| A02 | 两个比较视图、先点确认再等待 client、比较响应乱序 | 另一个视图与迟到读取不能替代已确认版本。重新加载也不丢后来输入 |
| A03 | 保存中继续输入、撤销回旧基线、重复保存、关闭最后视图 | 保存基线与实际写入一致。新输入仍可见，关闭队列不会漏掉未决文档，每次明确保存至多发出一次有效写 |
| A04 | SSH 写入已落盘但回执丢失、未落盘、内容相同但格式不同 | 三种情况分别核对。无自动重写，目标切换不把草稿写往新主机 |
| A05 | 同名本机、SSH、WSL、不同工作区、系统文件、会话资源、演示 | 明确来源的相同文档共享缓冲，跨域独立。受限来源不探测或打开文件，演示无真实请求 |
| A06 | Lua、C++、CMakeLists.txt、.m、无后缀、Svelte、Zig、未知扩展名 | 核对真实语法围栏、编辑着色、状态栏、降级提示、手动切换和自动识别，不只检查标签 |
| A07 | 创建、修改、移除项目关联，重启后再打开，切换目标与演示 | 项目内生效，其他项目不受影响。临时选择不持久化，删除后回到自动规则。未出现安装语言包入口 |
| A08 | 中文路径、带空格的显式链接、Windows 盘符、标题锚点、行列与范围、网络路径、API 名、MCP | 坐标准确，策略和来源未被绕开。范围终点不会静默丢失。不产生无关 Host 请求 |
| A09 | 双视图交替编辑、重叠替换、IME、多光标、撤销、切换语言、跨窗拖动 | 正文一致，编辑无回环。第 6 节两组撤销对照通过，选区与阅读锚点可解释，外部更新不丢输入 |
| A10 | 同文件同时有已暂存、未暂存、未保存与历史工具变化 | 各视图说明来源。仅暂存、取消暂存同样刷新。保留 Git 子目录前缀与工具调用归属 |
| A11 | Git 返回截断、进程超限、无权限、二进制、未跟踪、改名、缺末尾换行 | 各有合适提示，未知数不显示为零，部分计数不当总计，统一 / 并排 / 行号栏对同一补丁一致 |
| A12 | 选区前插入两行，新增行无对应磁盘范围，鼠标与快捷键各操作一次 | 可映射时显示磁盘真实行号，不可映射时说明原因。两种选择和取消均不保存原文件、不发送、不重复插入 |
| A13 | 选区含秘密、超限、检测失败，异步过程中切到另一个对话 | 受保护文字走现有通道，失败不插入。秘密明文不进入普通草稿、日志或临时文件，无跨会话投递 |
| A14 | 内置语法加载失败、慢结果返回、快速切换语言、隐藏后恢复 | 文件可立即阅读，重试有界，旧结果不覆盖最新语言和正文。只有 Shiki 的文件能进入明确的只读着色路径 |
| A15 | 三种信封同时读取文本与分块，取消、审批、断连、重连 | 四个文件读操作进入 bulk，inspect 保持 normal。控制请求可达，旧读失效，已发写入独立核对 |
| A16 | Markdown 分栏、表格切源码、PDF 记页、Office 未安装、图片导出、媒体最小化 | 专用查看器能力不回退，已编辑 CSV 不展示旧磁盘表格冒充新稿。隐藏资源按预期释放 |
| A17 | 旧布局、同安装重启、同 profile 换机、两个 Web 主机、旧 Host、权限撤销 | 重启保留原实例，换机隔离旧稿和偏好。身份不明或权限未核实时不写回。旧布局无新增必填字段 |
| A18 | 桌面和 Web，真实与演示，浅色与深色，同一挂载页 zh → en → zh | 语言菜单、冲突、错误、空态、快捷键、提示与无障碍名称同步。草稿、目标身份、选区和窗口位置不变 |
| A19 | 外部编辑器无事件修改、100 个突发事件、未经过路径探测直接打开文件、在途检查又收到提示 | 无事件修改由兜底发现。双视图共享一次在途检查，在途收到新提示时结束后有补查，持续事件不饿死其他活跃文档 |
| A20 | 枚举比较、syncIdentity、输入再撤销、覆盖、断线及迟到结果。另测 Runner 重入和解绑 | 不以字符串相等代替修订校验。旧确认不能采用或写入更新版本。saving 与 verifying 不被提前释放，同意图不重复发写 |
| A21 | 两行相邻独立修改、同点插入、巨大块、缺失基线、另一窗编辑后点击旧动作 | 用共同基线核对变更归属，记录判定结果。双栏通过时必须显示替换范围、仅改草稿、可撤销，旧块无效。未采用原型时验证固定对照与无误导按钮。若后续启用三方建议，再验证两项独立修改同时保留 |
| A22 | 工作区与提交分别输出 ASCII 和含中文的 L−1、L、L+1、L+2 字节补丁，另测 stderr 超限、旧端截断 | stdout 在 L 之内完整，超过 L 均提示过大。其余错误与部分结果不混同，计数为零时仍能审阅元信息 |
| A23 | 最后消费者取消、仍有其他消费者、旧 preload、Web 断开、引号与控制字符组成的 8 MiB 文本 | 分层记录实际取消，其他消费者不被误杀。超帧给出可读提示，未保存稿可复制或导出，首轮无分段编辑依赖 |
| A24 | 磁盘位置和选区快照分别插入、草稿恢复、复制、编辑片段与重发 | 核对四种返回结果与模型实际输入。标签丢失仍有来源，片段不隐式回读文件，编辑后不冒充原文。核对原文件未被写入且没有自动发送 |

**联合验收顺序。** 先跑 A01–A04、A20、A22–A23，确认 M0 数据与传输边界。再让同一个 SSH 项目走完第 1 节的旅程，核对 A05–A15、A19、A21、A24。最后验证 A16–A18。每项记录环境、输入、观察、结果与证据。未运行的项目明确标为未测，条件性能力注明已启用或已回退。

### 13.2 平台和专项要求

| 范围 | 必测内容 |
| --- | --- |
| Windows / macOS / Linux 桌面 | 当前支持的文件入口、路径大小写与分隔符、独立窗口、平台快捷键、关闭和更新确认。不可用的专用组件要有明确提示 |
| SSH / WSL | 以实际目标访问文件，断线重连不回落本机，文件读写与启动外部程序分开授权。WSL 只呈现当前 surfaceCapabilities 允许的动作 |
| Web | 不依赖 Electron 全局对象。浏览器关闭按 beforeunload 能力提示，拒绝不支持的桌面动作。M4 再增加范围请求和中断恢复 |
| M4 大文件 | 跨块编码、超长行、版本中途变化、跳到未索引行、局部搜索提示、二进制、旧端顺序读取、超限工作簿及资源回收 |

### 13.3 验证落点与发布判断

- 扩充 [fileDocuments.test](../apps/renderer/src/files/fileDocuments.test.ts)、[FileCloseDialog.test](../apps/renderer/src/files/FileCloseDialog.test.tsx)、[FileDockInstances.test](../apps/renderer/src/files/FileDockInstances.test.tsx) 及 [fileLinks.test](../apps/renderer/src/files/fileLinks.test.tsx)。纯函数按有限序列重放冲突、关闭、丢回执与迟到结果，Runner 另用可控异步夹具验证。
- [FilePane.test](../apps/renderer/src/files/FilePane.test.tsx#L10-L16) 当前替换了文本编辑器。新增真实 CodeMirror 挂载用例，验证语言实际加载、语法范围、镜像事务和撤销。保留 [行号测试](../apps/renderer/src/files/gitMarks.test.ts) 和 [补丁展示测试](../apps/renderer/src/git/GitPatch.test.tsx)，共享完整、超限及部分结果夹具。
- 复用 [本机 IPC 取消测试](../apps/desktop/test/security.test.ts#L367-L382) 和 [preload 接口测试](../apps/desktop/test/preload.test.ts#L130)，补齐 workspace / system 文件调用方、资源租约、远程信封、共享消费者和旧端降级。为 Composer 同时断言胶囊显示、插入结果与序列化正文。
- Host 侧延伸 [工作区文件](../apps/desktop/test/workspace-files.test.ts)、[系统文件](../apps/desktop/test/system-files.test.ts)、[资源租约](../apps/desktop/test/file-resources.test.ts)、[Git 服务](../apps/desktop/test/git-service.test.ts)。用可取消的假流和真实受控小仓库验证失败区分，不能只在 Renderer 手造一个 truncated 值。
- 按 [工程检查入口](../AGENTS.md) 选择受影响切片。涉及界面文案时执行 [本地化检查](../docs/localization.md)。性能实验单独保留构建、数据、原始指标、前后对照与未验证平台，不将波动性基准塞进核心单测。

```powershell
npm run check -- --only renderer
npm run check -- --only desktop
npm run check -- --production
```

**首轮完成判据。** A01–A24 均有与支持范围匹配的验收记录，新增风险有明确负责人和处理结论。陈旧版本覆盖、静默丢稿、跨目标写入、未授权正文进入对话、部分差异冒充完整结果均阻止发布。确认旧写入路径和重复解析逻辑已移除，性能目标以 M0 核定的同口径结果判定。A21 可按明确的只读回退路径通过，不代表交互原型验收成功。M4、自动三方合并和额外语言包分别验收。

**验证边界。** 设计依据包括 v0.2.20 源码、内存 Host 时序对照、模拟 preload、真实 HostProcessRunner 受控输出、wireFrame、已有 dist、语言矩阵、状态事务和 Markdown 小样本实验。MergeView 6.13.0 只在隔离环境用 EditorState 和 jsdom 验证，没有加入项目依赖。文中的检查命令是实施后的入口。尚未运行新架构的生产构建、真实 Electron 跨窗与 IME、真实 SSH / WSL 写入、真实超大 Git 仓库和多端资源压测。
