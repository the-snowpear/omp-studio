# Changelog

All notable changes to OMP Studio are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed

- 带有浮动或最小化工具窗口的会话切回主对话区后，正文、资源管理器和输入区可继续使用，不再报 `Conversation client is closed`（[#139](https://github.com/the-snowpear/omp-studio/issues/139)）。
  Returning to a conversation with a floating or minimized tool window keeps the transcript, Explorer and composer connected without a `Conversation client is closed` error ([#139](https://github.com/the-snowpear/omp-studio/issues/139)).
- 子代理名册与详情区分实时模型和最近记录模型。实时快照缺少模型时优先保留该代理本次运行中最后一次明确的型号，避免换模后停靠又显示旧值（[#137](https://github.com/the-snowpear/omp-studio/issues/137)，[#141](https://github.com/the-snowpear/omp-studio/pull/141)）。
  Agent rosters and details distinguish live and last recorded models. When a snapshot omits the model, the latest explicit reading for that run takes priority over older archive data, including after a model switch and park ([#137](https://github.com/the-snowpear/omp-studio/issues/137), [#141](https://github.com/the-snowpear/omp-studio/pull/141)).

## [0.2.23] - 2026-12-29

### Added

- 侧栏用绿点和「已完成」标出后台会话的未读结果，直到前景对话加载完成或开始新一轮对话才清除。可在「设置 → 对话与输入 → 会话操作」改为 10 分钟后自动清除，不影响置顶或排序（[#136](https://github.com/the-snowpear/omp-studio/issues/136)）。
  A green dot and a “Completed” label now mark unread results from background sessions until the foreground transcript finishes loading or you start another turn. Choose **10 minutes** in Settings → Conversation and input → Session actions to clear them automatically. Pins and sorting are unchanged ([#136](https://github.com/the-snowpear/omp-studio/issues/136)).
- 子 Agent 对话顶部在模型名旁显示当前思考档位，区分自动判档（如 `Auto · XHigh`）与固定档位（如 `High`），与「模型与思考」详情共用同一份实时读数；未连接、已停靠或读取失败时不显示（[#140](https://github.com/the-snowpear/omp-studio/issues/140)）。
  The subagent conversation header now shows the current thinking level beside the model name, telling auto (`Auto · XHigh`) from a fixed level (`High`). It shares one live reading with the Models and thinking details, and stays hidden while the agent is offline, parked or unreadable ([#140](https://github.com/the-snowpear/omp-studio/issues/140)).
- Agent Hub 新增多选控制弹窗（支持按运行代次围栏对多个运行中/排队代理批量引导、停止当前轮、可视化切换模型与 `:effort`/`:fast` 后缀，或终止代理），并将详情页待办进度升级为带进度条与阶段计数的折叠卡片。
  Added a multi-agent controls modal in Agent Hub (generation-fenced batch steer, stop current turn, model switching with a visual chat model picker and `:effort`/`:fast` suffixes, and kill) and redesigned the dossier todo progress card with a progress bar and phase counters.
- 模型配置新增会话级角色覆盖、**神经元剂量**（`/dose`，支持预设与切换模型自动暂停，不支持模型默认折叠）与**模型指令**（用户/项目 Markdown 指令及匹配检查）；账户状态支持指定重置券确认兑换；本地交接弹窗（`/handoff --local`）新增「仅保存」并支持一键复制保存路径。
  Added session-scoped model role overrides, **Neuron doses** (`/dose`, with presets, auto-pause across model switches and automatic collapse on unsupported models) and **Model instructions** (user/project Markdown files with live selector matching). Account status supports confirmed exact saved-reset redemption, and `/handoff --local` adds Save only with one-click path copy.
- 新增 `tools.textToolCalls` 按模型权限面板（内联高风险提示词注入确认，纯对话自动锁定）与默认值变更（如 `steeringTarget`）双栏对比确认卡；Live 实时语音新增本机桌面通话通道、通话中切换语音模型与空闲自动挂断。
  Added per-model `tools.textToolCalls` permission controls with an inline prompt-injection confirmation panel (locked in Chat sessions) and a side-by-side default-change review card (e.g. `steeringTarget`). Live audio adds a local desktop device route, mid-call voice model switching and idle auto-disconnect.

### Changed

- 上游 OMP 升级至 **19.8.14**（`b5d5c0788df0edc83b960a1765eae2158de9b53e`，涵盖 `19.8.3`–`19.8.14` 共 12 个上游版本，内置 Runtime `19.8.14-studio.11`），模型目录刷新至 `e7d372e094e2224a`（6,772 条模型），按上游移除年度回顾 Wrapped 页面，并刷新 README 与官网截图（含 Agent Hub 轨道视图与首页完整 Token 趋势图）。
  Upgraded upstream OMP to **19.8.14** (`b5d5c0788df0edc83b960a1765eae2158de9b53e`, covering 12 releases from `19.8.3` to `19.8.14`, bundled Runtime `19.8.14-studio.11`), refreshed the model catalog to `e7d372e094e2224a` (6,772 models), retired Wrapped in line with upstream, and refreshed README and website screenshots (including Agent Hub Orbit view and the full Home Token chart).

### Fixed

- 修复加载更早历史消息失败时影响当前可见对话区就绪状态的问题；修复打开 Git 提交差异时丢失原文件名的问题（[#135](https://github.com/the-snowpear/omp-studio/pull/135)）。
  Kept visible conversation transcripts ready when loading older message pages fails, and preserved original filenames when opening Git commit diffs ([#135](https://github.com/the-snowpear/omp-studio/pull/135)).
- 修复本机 Live 语音控制管道未按换行符精确分帧的问题，并补齐设置页结构化编辑器与默认值审查同现、Live 空状态间距及 Web 路由锁定跳转等界面细节。
  Fixed newline framing on the local Live audio control pipe and resolved UI edge cases including coexisting default-change reviews with structured setting editors, idle spacing in Live Audio, and a direct Roles shortcut when Web search routing is session-locked.

## [0.2.22] - 2026-12-25

### Added

- 无限画布支持 8 方向自由缩放卡片（拖拽四角按住 `Shift` 保持比例、`Esc` 取消、双击边角或通过工具条/右键菜单重置）、新增图片对比卡（支持横向/纵向卷帘、并排、上下、叠加混合、像素差异与导出对比 PNG）以及覆盖画布、单卡、多选和连线的分级右键菜单（含对齐分布、自动排版、视频截帧、提示词提取与跨卡复制参数）。
  Added 8-direction card resizing in Infinite Canvas (hold `Shift` on corners to lock aspect ratio, `Esc` to cancel, double-click or menu to reset), an Image Compare card (horizontal/vertical curtain, side-by-side, stacked, overlay blend, pixel diff, and PNG snapshot export), and tailored context menus for the pane, single cards, multi-selections and edges (alignment, distribution, auto-arrange, video frame capture, prompt extraction and parameter copy).
- 无限画布支持直接粘贴系统剪贴板中的截图、本地复制的图片/视频/音频/文本文件以及纯文本生成对应卡片；在文本框编辑时粘贴媒体会自动在旁创建媒体卡片。
  Added direct OS clipboard pasting in Infinite Canvas for screenshots, copied local image/video/audio/text files and plain text; pasting media while editing a text card spawns a media card beside it.

### Changed

- 因画布协议镜像同步更新，内置 Runtime 补丁集递增至 `19.8.2-studio.4`（上游 OMP 仍固定于 `19.8.2` / `e3b95344b3f24c7bbe42c9e482b05419cd337a00`），并在工具链测试中补齐 `series.json` 摘要漂移拦截。
  Advanced the bundled Runtime patchset to `19.8.2-studio.4` after syncing the Canvas protocol mirror (upstream OMP remains pinned at `19.8.2` / `e3b95344b3f24c7bbe42c9e482b05419cd337a00`) and added a tooling test guarding `series.json` digest drift.

### Fixed

- 修复 Git 提交历史、差异补丁与分支冲突统计对中文及特殊字符文件名的路径处理问题，并在签名提交配置或带注释标签下保持历史读取稳定（[#134](https://github.com/the-snowpear/omp-studio/issues/134)）。
  Preserved non-ASCII and special Git filenames across commit history, diff headers and blocked-switch line stats, and kept history reads intact under `log.showSignature=true` or annotated tags ([#134](https://github.com/the-snowpear/omp-studio/issues/134)).
- 修复启用背景（预设、图片或视频）后，持久工作台外壳、顶栏与二级页面遮挡背景层或层级透明度不一致的问题，并隐藏被画布前景对话覆盖的低层窗口以避免透视重影（[#128](https://github.com/the-snowpear/omp-studio/pull/128)）。
  Fixed enabled backgrounds (presets, images or videos) being obscured by opaque containers or mismatched shell translucency across the persistent workspace shell, top bar, navigation rail, secondary pages and maximized conversations, and hid occluded lower windows behind layered canvas conversations to prevent bleed-through ([#128](https://github.com/the-snowpear/omp-studio/pull/128)).

## [0.2.21] - 2026-12-22

### Added

- 文件窗口支持按项目关联语法、比较可编辑草稿和只读磁盘快照，以及将核对过的磁盘行号或未保存的选区加入对话草稿。
  Set project-specific syntax associations, compare an editable draft with a read-only disk snapshot, and add verified line references or unsaved selections to chat drafts.
- 超过八行的用户消息自动折叠。可用 Alt + 滚轮调整显示高度，按会话保留阅读位置。思考卡片的操作按钮和可用时长改为悬浮显示。
  User messages longer than eight lines fold automatically. Use Alt + scroll to resize them and resume reading per chat. Thinking controls and elapsed time, when available, float over the text.

### Changed

- 同一文件的多个视图共享编辑内容，各自保留选区和撤销记录。Git 差异视图标明比较来源，分别着色旧版和新版，并提示未跟踪、二进制、超限或不完整的结果。
  Views of the same file share edits and keep independent selections and undo histories. Git diffs identify the compared versions, highlight each side separately and flag untracked files, binary content, size limits and partial results.

### Fixed

- 修复首条消息前元数据过大时遗漏历史会话的问题（[#131](https://github.com/the-snowpear/omp-studio/issues/131)）。改善长对话回填时的内容显示、滚动与工具定位（[#132](https://github.com/the-snowpear/omp-studio/issues/132)）。
  Restored session discovery when large metadata precedes the first message ([#131](https://github.com/the-snowpear/omp-studio/issues/131)). Improved visibility, scrolling and tool navigation while long conversations load ([#132](https://github.com/the-snowpear/omp-studio/issues/132)).
- 远端重连时重新核对文件归属。保存回执丢失时读回文件内容和换行格式，避免重复写入。文件类型与错误提示随窗口语言更新。
  Recheck file identity on reconnect. Recover lost save acknowledgements by reading back the content and line endings without resending the write. File type labels and errors follow the window language.

## [0.2.20] - 2026-12-19

### Added

- 新增 Precise 模式、主任务运行时的 Aside 旁路提问、音频附件和回复用量明细。支持直接编辑折叠的粘贴文本，在对话里查看标签页、卡片、分栏、步骤、统计、树、提示与折叠块。
  Added Precise mode, Aside questions during active runs, audio attachments and per-reply usage. Edit collapsed pastes in place and view tabs, cards, columns, steps, stats, trees, callouts and collapsible blocks in replies.
- 首页或 `/wrapped [year]` 可查看年度回顾，支持播放、配乐、收藏并选择卡片导出 GIF（分享前按上游规则脱敏）。扩展的搜索选择器支持检索、分页与图标，回答、表单备注、编辑器和 BTW 可用 `@` 补全文件路径。Live 语音可选择自动、Codex 或 Stencil 服务及客户端麦克风和扬声器。
  Open Wrapped from Home or `/wrapped [year]` with playback, soundtrack, favorites and redacted GIF export. Search extension choices across pages with icons, complete file paths with `@` in answers, form notes, editors and BTW, and choose a Live provider, microphone and speaker.
- 会话托盘显示下次发送前的待压缩任务（支持跳过本次压缩并保留新模型）以及模型预设中未保存的角色与默认推理档位。可复制整段 BTW 问答，确认后转交主会话并去重。Live 转写和计费时长可在会话历史及归档中只读查看。
  The session tray shows pending compaction (with a skip option that keeps the selected model) and unsaved model preset roles and default efforts. Copy a full BTW conversation or confirm its deduplicated transfer to the main chat. Live transcripts and billable duration are available read-only in session history and archives.
- 在首个输出前按 Esc 可撤回问题并恢复附件，保留发送后新写的草稿。Ask 表单支持未选项的多行附注和图片。新增 `/live`、`/git`、`/hub`、`/skills`、`/copy`、`/open` 与 `/annotate code-review|last|session` 桌面快捷入口。
  Press Esc before the first output to restore the question and attachments alongside your new draft. Ask forms support multiline notes and images on unselected options. Added desktop shortcuts for `/live`, `/git`, `/hub`, `/skills`, `/copy`, `/open` and `/annotate code-review|last|session`.
- 为 WSL 项目启用本地文件管理器显示等本地文件操作，在桌面、远端（WSL 仅 `fileReveal`）与 Web 启动引导中显式对齐 `surfaceCapabilities`，并更新中英文提示文案。
  Enabled local file manager actions for WSL projects, aligned explicit `surfaceCapabilities` across desktop, remote (WSL `fileReveal` only) and Web bootstraps, and updated bilingual SSH-only copy.

### Changed

- [上游 OMP 升级至 19.8.2](docs/migrations/omp-19.8.2.md)（`e3b95344b3f24c7bbe42c9e482b05419cd337a00`，内置 Runtime `19.8.2-studio.3`）。更新模型目录（6,639 条）和设置目录（580 项，移除 `out.enabled` 与 `provider.appendOnlyContext`），支持 `persistent` 思考档位、`compat.uncachedInstructions`、MiMo `xiaomi-tts` 语音合成、恢复默认角色，以及无提示文本的原生命令参数与 `/reload` / `/refresh` 的 `tree`、`keep`。
  [Updated OMP to 19.8.2](docs/migrations/omp-19.8.2.md) (`e3b95344b3f24c7bbe42c9e482b05419cd337a00`, bundled Runtime `19.8.2-studio.3`). Refreshed the model catalog (6,639 entries) and settings registry (580 items, removing `out.enabled` and `provider.appendOnlyContext`), with support for `persistent` effort, `compat.uncachedInstructions`, MiMo `xiaomi-tts` speech synthesis, restoring default roles, native command arguments without inline hints, and `tree`/`keep` for `/reload` and `/refresh`.
- 桌面壳升级至 **Electron 45.8.2**（[#125](https://github.com/the-snowpear/omp-studio/pull/125)），对齐 `node-abi`、`electron-builder`、`electron-updater`、`@electron/asar` 与原生构建工具；剪贴板图片写入和本地加密存储迁移至异步 API；明确 Node.js 要求为 `^22.22.2 || ^24.15.0 || >=26.0.0`。
  Upgraded the desktop shell to **Electron 45.8.2** ([#125](https://github.com/the-snowpear/omp-studio/pull/125)), aligning `node-abi`, `electron-builder`, `electron-updater`, `@electron/asar` and native tooling; migrated clipboard image writes and encrypted local stores to asynchronous APIs; documented Node.js requirements (`^22.22.2 || ^24.15.0 || >=26.0.0`).
- macOS Linux 交叉编译所用的 Apple Command Line Tools SDK 从已下架的 Xcode 27.2（`142-50405`）更新至 Xcode 27.3（`142-28105`，`MacOSX27.3.sdk`）。
  Updated the Apple Command Line Tools SDK pin for Linux-hosted macOS cross-compilation from withdrawn Xcode 27.2 (`142-50405`) to Xcode 27.3 (`142-28105`, `MacOSX27.3.sdk`).

### Fixed

- 修复 `/prewalk` 和 `/fast` 的控制参数可能被当成提示词发送的问题。支持改写提示词的命令保留富文本和图片。文件移动显示来源和目标路径，相邻未结束的等待轮询合并计数，行内提交哈希附图标。
  Fixed control arguments for `/prewalk` and `/fast` being sent as prompts. Prompt rewrites keep rich text and images. File moves retain source and target paths, adjacent active wait polls combine counts, and inline commit hashes show an icon.
- 统一偏好与实际服务档位和套餐并发上限的显示，补齐 `stencil-systemone` 评判模型的用量明细。技能列表在旧 Host 缺少文件标识时兼容按名称与作用域唯一匹配。
  Aligned effective service tiers and plan concurrency limits across views, and included `stencil-systemone` judges in usage breakdowns. Skills fall back to unique name/scope matching on older Hosts lacking file identities.
- 修复大图导致分叉回执或 BTW 追问失败（新增双向分块协商与有界重组）、切换话题后错用附件，以及快速提交或跳过 Ask 时遗漏尚未读完的附图。
  Fixed large images interrupting forks and BTW follow-ups via bidirectional chunking and bounded reassembly. Switching topics preserves each turn’s attachments, and Ask waits for pending pasted images before submitting or skipping.
- `/goal set` 现在随首条任务创建或替换目标。修复定时取消指令忽略多余参数、采样指令截断尾部参数、预设保存后列表刷新失败重复确认和旧通话解除静音回执影响新通话的问题。
  `/goal set` now creates or replaces the goal with its first prompt. Fixed unintended schedule cancellations, truncated sampling arguments, duplicate preset confirmations after refresh failures, and stale Live unmute acknowledgements.
- 修复 Aside 自动注入失败时未等待送达即重排队的问题；如实报告 Live 可用性并本地化采集故障；限制回复与搜索内存；校验选择搜索、图标边界、Wrapped、媒体 Blob 读取与模型音频覆盖项；确保打包 Node 校验器可加载 Runtime 错误类型。
  Awaited Aside auto-inject delivery before re-queuing failed turns, reported truthful Live availability with localized capture faults, bounded reply and search memory, validated search/icon bounds and hardened Wrapped, media blobs, model audio overrides and Node artifact error imports.
- 修复 SSH 和 WSL 的本机模型网关把新上游的首个 Studio 修订误判为旧版的问题。更新远端环境后，授权检查会比较完整 Runtime 版本。
  Fixed SSH and WSL model gateways rejecting the first Studio revision of a newer OMP release. Updated remote hosts compare the full Runtime version.
- 修复多会话退出时工作树清理竞争与超时问题：按启动代次从新到旧停止驻留 Runtime；最终退出阶段取消无人值守的破坏性删除确认并保留未提交改动；共享 Host 退出阶段允许释放已有视图且不再误报停止警告。
  Fixed multi-session shutdown races and timeouts during worktree cleanup by stopping resident Runtimes newest first, cancelling unattended destructive removals during final drain to preserve uncommitted changes, and allowing existing views to close cleanly while the shared Host drains.

## [0.2.19] - 2026-12-18

### Added

- 可为每个 SSH 连接和 WSL 发行版分别授权使用工作主机上的回环模型服务。新增和变更的供应商默认停用。本机网关支持 OpenAI Responses 和 Chat Completions。
  Grant access to loopback model services separately for each SSH connection and WSL distribution. New and changed providers start disabled. The local gateway supports OpenAI Responses and Chat Completions.

- 启动时可查看本地运行环境的安装、校验和恢复进度。等待超过 10 秒可展开步骤记录，进入工作台后可在标题栏继续查看。
  Follow local runtime setup, verification and recovery during startup. Expand the step history after 10 seconds or follow unfinished work in the title bar.
- 写入、编辑、求值和 Bash 工具在生成参数时可显示实时预览。较长的预览只保留末尾 32 KiB。
  Watch arguments appear as they are generated for Write, Edit, Eval and Bash. Long previews show the last 32 KiB.
- 点击待评审的计划卡可以重新打开已收起的评审区。已执行或已请求修改的计划优先打开 Markdown 文件，文件不可用时可查看历史正文。
  Select a pending plan card to reopen its review. After execution or a request for changes, the card opens the Markdown file or shows the saved plan if the file is unavailable.

### Changed

- 内置 Runtime 更新至 `19.5.0-studio.39`。使用本机模型网关前请一并更新远端环境。
  Updated the bundled Runtime to `19.5.0-studio.39`. Update the remote environment as well before using the local model gateway.

- 输入框不再标注模型选择来源。普通档位只显示模型名，其他档位在名称左侧显示图标，悬停可查看档位。
  The composer no longer labels how the model was selected. Normal speed shows just the model name. Other speeds show an icon to its left, with the speed available on hover.
- 归档等操作提示改在工作区顶部居中显示，不再遮挡底部输入框。
  Toasts such as archive confirmations now appear at the top center of the workspace, clear of the composer.
- 侧栏按项目显示对话与分支，长列表只渲染可见区域附近的条目。长工具输出可在原处展开或在独立阅读窗口查看。
  The sidebar groups conversations and branches by project and renders only entries near the viewport. Expand long tool output in place or open it in a separate reader.

### Fixed

- 登录 GitHub Copilot 等供应商时，模型设置会在倒计时旁显示设备码。点击「复制并打开登录页」即可继续，离开登录页会取消等待。
  Model Settings shows the device code beside the countdown for GitHub Copilot and other providers. Choose “Copy and open sign-in page” to continue. Leaving the sign-in panel cancels the request.
- 修复 Windows 上将磁盘根目录作为项目后重启可能无法连接本地服务的问题。已禁用的内置模型供应商可重新启用。
  Fixed a local service startup failure after reopening a Windows drive root as a project. Disabled built-in model providers can be enabled again.
- 修复同一命令多次编辑同一文件时遗漏变更，以及大型写入的新增行数显示为零的问题。
  Fixed missing file changes after repeated edits within one command and incorrect zero line counts for large writes.

## [0.2.18] - 2026-12-14

### Added

- 在项目草稿中选择新工作树的基准和名称，按需复制未提交的修改。发送后可以查看检出和初始化进度。
  Choose a base and name for a new worktree in a project draft, optionally copy local changes and follow checkout and setup progress.
- 输入框支持补全斜杠指令、编辑参数和「作为正文发送」。技能抽屉与输入框同步显示草稿中已选的技能。
  Complete slash commands, edit arguments or choose Send as text. The Skills drawer and composer share the draft’s skill selection.

### Changed

- 回退到用户消息后可在原会话修改并重发，保留其他分支和已产生的用量。Host 按会话调度待发消息。内置 Runtime 更新至 `19.5.0-studio.23`。
  Rewind to a user message and revise it in place. Other branches and recorded usage are preserved. The Host schedules pending messages per conversation. Updated the bundled Runtime to `19.5.0-studio.23`.
- 更新统计、媒体、评测、服务和归档等页面的布局。Windows 标题栏使用自绘按钮，支持 Windows 11 贴靠布局。([#111](https://github.com/the-snowpear/omp-studio/issues/111))
  Updated the layout of statistics, media, evaluations, services and archives. Custom Windows title bar buttons support Windows 11 Snap Layouts.

### Fixed

- 修复发送图片后缩略图短暂消失的问题，历史图片在加载前会预留位置。
  Keep thumbnails visible during message delivery and reserve space for images while loading history.

- Bash 工具卡展开执行过程时不再撑高对话。命令输出和执行步骤可在卡片内分别滚动查看。
  Expanding a Bash execution trace no longer stretches the conversation. Scroll through command output and execution steps separately within the card.

- 修复空闲后继续对话时，生成速度记录可能导致会话意外分叉、后续对话缺少上一轮上下文的问题。([#110](https://github.com/the-snowpear/omp-studio/issues/110))
  Fixed an issue where recording generation speed after an idle period could split a conversation into two branches and leave the previous turn out of context.

- 修复同一条消息粘贴多张截图时可能发送失败的问题。大图会分块传输，超限时输入框会显示大小、上限和处理建议，并保留草稿与附件。([#109](https://github.com/the-snowpear/omp-studio/issues/109))
  Fixed failures when pasting multiple screenshots into one message. Large images transfer in chunks. If a message exceeds the limit, the composer shows its size, the limit and suggested next steps while keeping the draft and attachments.

- 在会话中右键点击文件时，「打开方式」子菜单会在主菜单旁展开，不再出现横向滚动条。已安装的 VS Code、Cursor 和 Windsurf 会显示各自的图标。
  When you right-click a file in a conversation, the Open With submenu now opens beside the menu without a horizontal scrollbar. It shows icons for VS Code, Cursor and Windsurf when installed.

- 本机模型配置跟随当前对话刷新授权目录。尚未验证的供应商不再显示为离线，验证前不显示可用数量。
  Local model settings now refresh authorized models for the current conversation. Unverified providers no longer appear offline, and availability counts wait for verification.

## [0.2.17] - 2026-12-13

### Added

- 本机可发起不使用工具的纯对话，并可将其分叉到项目。桌面工作台支持打开 SSH 和 WSL 项目。
  Start tool-free local chats and fork them into a project. Open SSH and WSL projects from the desktop workbench.
- 分支图支持对比同项目的会话路径。可用 `/move` 或 `/cd` 移动当前会话。
  Compare session paths within a project in the branch map. Move the current session with `/move` or `/cd`.
- 归档会话时可继续浏览其他对话，完成后可从提示中撤销归档。
  Continue browsing other conversations during archiving and undo a completed archive from the notification.
- 侧栏把分叉出的对话收在来源会话下，用连线标出来路，可整支折叠；分叉行的右键菜单可把它移出所在分支，之后也能移回。
  Nest forked conversations under their source in the sidebar with connector lines and collapsible families; a fork's context menu moves it out of its family and back again.

### Changed

- 内置 Runtime 更新至 `19.5.0-studio.13`。桌面端可在后台下载更新，准备好后由用户确认重启。
  Bundle Runtime `19.5.0-studio.13`. The desktop app can download updates in the background and waits for confirmation to restart.
- 「下一条消息建议」默认关闭。开启后会调用模型并产生额外用量。已有明确设置保持不变。
  Next-message suggestions are off by default. Enabling them can incur extra model usage. Existing explicit preferences are preserved.

### Fixed

- 新建会话时，首条消息会等待工作树选择完成，并在选定的工作区发送一次。
  Wait for the worktree choice before sending the first message once in the selected workspace.
- 跨项目移动后保留原窗口的会话与草稿。浏览其他项目的历史时，最近会话、时间线及恢复操作按各自项目区分。
  Keep the original window and draft when moving a session. Keep recent sessions, timelines and restore actions scoped to the correct project.
- 分支图可识别以父会话 ID 记录的 CLI 分叉，其他会话独有的消息可打开所属会话。Wayland 上不再错误显示窗口已置顶。
  Recognize CLI forks linked by parent ID and open the owning session for messages unique to another branch. Show the actual window pin state on Wayland.
- 后台活动中可忽略某次服务失败。重启后该提醒保持隐藏，服务历史和日志仍可查看。同一次失败只计数一次，已结束任务的时长不再增长。（#106）
  Dismiss a failed service run in the Activity Center across restarts while keeping its history and logs. Count each failure once and freeze elapsed time when a task ends. (#106)

## [0.2.16] - 2026-12-11

### Added

- Composer 未发送草稿支持重启恢复，侧栏标记有草稿的会话；支持的附件与引用独立保存，不持久化临时秘密值和进程内引用。
  Restore unsent Composer drafts after restart and show draft indicators in the sidebar; persist supported attachments/references separately, but not ephemeral secrets or process-only references.
- 新增会话引用、活动中心与生成速度图表，便于定位相关会话、查看后台活动和检查请求/生成过程。
  Add session references, an Activity Center and generation-speed charts for locating conversations, reviewing background activity and inspecting request/generation intervals.
- 兼容 Runtime 支持对话回退与撤销、已保存分支导航，以及不打断原会话的分叉；文件恢复仅针对 Runtime 跟踪且通过安全检查的变更。
  Add compatible-Runtime rewind/undo, saved-branch navigation and forks that leave the source conversation running; file restoration is limited to safe, Runtime-tracked changes.
- 终端新增可配置的右键菜单，支持剪贴板操作、全选、清屏与终端 URL；保留 TUI 鼠标上报的普通右键行为。
  Add a configurable terminal context menu for clipboard actions, select all, clear and terminal URLs while preserving ordinary right-click for TUI mouse reporting.
- macOS 本地源码打包可在 Intel Mac 上原生构建 darwin-x64 应用、DMG 与更新 ZIP；交叉构建仍被拒绝，官方发布仍仅提供 Apple Silicon。
  Build local darwin-x64 apps, DMGs and update ZIPs natively from source on Intel Macs; cross-builds remain refused and official downloads remain Apple Silicon only.

### Changed

- 切换对话时保留工作台状态、草稿与阅读位置，大型对话记录分段准备。Windows x64 正式包同机对照中，暖切正文就绪中位数从 v0.2.15 的 517.5 ms 降至 189.1 ms，冷切中位数从 931.3 ms 降至 572.9 ms。
  Preserve workbench state, drafts and reading position across conversation switches and prepare large transcripts in stages. In matched Windows x64 release builds, median warm transcript readiness fell from 517.5 ms in v0.2.15 to 189.1 ms. Median cold readiness fell from 931.3 ms to 572.9 ms. [双语实测图表 / Benchmark charts](docs/releases/v0.2.16.md)
- Runtime patchset 更新至 `19.4.3-studio.6`；恢复时优先尝试复用现有 Bridge，并限制自动恢复与启动错误摘要。
  Update the Runtime patchset to `19.4.3-studio.6`; recovery prefers an existing Bridge where possible and bounds automatic retries and startup error summaries.
- 更多 Runtime 设置现在有简体中文名称、说明和选项。切换语言时保留正在编辑的设置。
  More Runtime settings now have Simplified Chinese names, descriptions and options. Switching languages preserves edits in progress.

### Fixed

- 修复分支回退/分叉、会话切换和过期读取可能导致的旧内容或错误工作区状态；保留来源会话流式任务。
  Fix stale content or workspace state around branch rewind/fork, conversation switching and delayed reads; preserve streaming work in the source conversation.
- 修复同名技能的身份混淆，并改进 Runtime 启动失败诊断与桌面活动提醒。
  Prevent same-named skills from being confused and improve Runtime startup diagnostics and desktop activity notifications.
- 修复长回复流式显示和切换会话时旧内容持续占用内存的问题。桌面工作台崩溃后会尝试重新加载窗口并连接原有后台会话，多次失败后可手动重试。
  Release memory held by earlier renders during long replies and conversation switches. If the desktop workbench crashes, Studio tries to reload the window and reconnect to existing background sessions, then offers a manual retry if recovery keeps failing.

## [0.2.15] - 2026-12-08

### Added

- Composer 引用菜单接入原生分类搜索，支持目录连续补全、命名空间与内部 URI；主输入框可将开头的可用本地子代理地址作为消息收件人。
  Add categorized native Composer references with directory continuation, namespaces and internal URIs, and allow an eligible local subagent at the start of the main Composer to become the recipient.
- 大段粘贴提供包裹块、折叠芯片、展开编辑和会话文件四种方式；媒体导入显示进度并支持取消，单附件上限 64 MiB。
  Add wrapped-block, collapsed-chip, expanded-edit and session-file choices for large pastes, plus cancellable media imports with progress and a 64 MiB per-attachment limit.
- 接入秘密粘贴检测、会话锁芯片、显式授权的命名秘密元数据和加密保存；秘密值使用私有输入通道，含秘密的长文本不保存为普通文件。
  Add secret-paste detection, session-bound lock chips, explicit access to named-secret metadata and encrypted storage; values use the private input channel, and detected secret content cannot become an ordinary paste file.
- 新增会话定时提示的添加、查看与取消，支持相对时长、本地时间和可用的额度恢复时间；待发提示阻止空闲回收，退出时提醒。
  Add session scheduled prompts with relative/local/reset times, listing and cancellation. Pending prompts prevent idle recycling and appear in exit confirmation; delivery requires the session to remain running.
- 支持会话 temperature、topP、topK 覆盖与恢复继承，以及当前服务商 OAuth 账户固定/取消固定，并区分手动固定和自动亲和。
  Add per-session temperature/topP/topK overrides and inheritance reset, plus OAuth account pinning/unpinning that distinguishes explicit selection from automatic affinity.
- 接入原生严格审批快捷键、清空/中断/退出确认和粘贴阈值偏好，冷草稿与应用退出无需启动 Runtime 即可读取全局/项目配置。
  Respect native strict approval keys, clear/interrupt/exit confirmation and large-paste preferences, including global/project reads for cold drafts and app exit without starting a Runtime.
- 自定义模型和目录覆盖补齐请求兼容开关、thinking 格式、会话/缓存请求头、音色和语音格式，支持显式关闭及恢复继承。
  Extend custom models and catalog overrides with request compatibility switches, thinking formats, session/cache headers, voices and speech formats, including explicit false and inheritance reset.
- 模型供应商支持品牌标识、网站图标、本地上传和自定义字母图标，选择保存在本机。
  Model providers support brand marks, site icons, local uploads and custom monograms, with preferences stored locally.
- 工具调用行与折叠摘要展示模型查看过的图片，支持大图预览和截图跳转；连续工具链按响应轮次交替显示色带。
  Show viewed images in tool rows and collapsed summaries, with full-size previews and frame links, and alternate rail colors by response round.
- MCP 支持当前进程内动态挂载、卸载、重启与信息请求的接受/拒绝/取消；已学习技能可查看来源及授权历史关联，并可忘记后刷新。
  Add process-scoped MCP mounting, unmounting, restart and elicitation accept/decline/cancel; inspect learned-skill provenance and authorized history links, or forget a skill and refresh it.
- 新增 GitLab Issues/MR、讨论、文件差异和流水线读取面板，以及协调原生会话记录的项目迁移。GitLab 读取需要已登录的 glab。
  Add GitLab issue/MR, discussion, diff and pipeline reading with authenticated glab, plus project relocation coordinated with native session records.
- 新增 Working Memory/Model Size 评测入口（参数量为估算）、进程报告/内存/可用 CPU profile 采集、凭据加密诊断和预测统计；Live 适配原生 26 个音色。
  Add Working Memory/Model Size evaluation with estimated parameter counts, process/memory/available CPU-profile capture, auth-encryption diagnostics and prediction statistics; expose the native set of 26 Live voices.

### Changed

- 内置 Runtime 从 19.2.1 升级到 OMP 19.4.3，正式身份为 19.4.3-studio.1；审批、并发工具、Browser Relay v2、Jinja2 模板和焦点子代理命令使用原生语义。
  Upgrade the bundled Runtime from 19.2.1 to OMP 19.4.3, released as 19.4.3-studio.1, using native approval, concurrent-tool, Browser Relay v2, Jinja2 and focused-subagent semantics.
- 新对话先建立草稿，按需启动 Runtime；复用常驻工作台壳和环境读取，隔离各目标草稿、模型/预设与 thinking 选择。
  Stage new conversations as drafts and start the Runtime on demand; reuse the persistent workbench and environment reads while isolating draft/model/preset/thinking choices by target.
- 模型目录增加 models.dev、OpenRouter、Studio CDN 和 GitHub 回退与过期更新，补齐缺失的图像/工具/费用/上下文/thinking 信息，同时保留手动配置。
  Refresh model catalogs through models.dev, OpenRouter, Studio CDN and GitHub fallbacks, enriching missing vision/tools/pricing/context/thinking metadata while preserving manual configuration.
- 统一设置按原生目录分组、搜索和显示六类来源；敏感值只返回配置状态，预览数据按需加载，中英文实时切换保留编辑状态。
  Group and search settings from the native registry with six source types; return only sensitive-setting status, load fixtures on demand and preserve editing state during live language changes.
- 模型配置使用 YAML 文档节点写入，Provider 草稿与保存共用映射，保留配置注释、未知字段、换行格式和既有凭据；拆分 Runtime 服务组装、Host 领域路由及桌面单 Worker 生命周期。
  Use YAML document edits and one provider mapping for previews and saves, preserving comments, unknown fields, line endings and stored credentials; separate Runtime service assembly, Host domain routing and desktop single-worker lifecycle.
- 将队列富文本对账移至 Runtime overlay；统计数据库解除循环依赖并在独立 Worker 中聚合，反汇编 Worker 共用分页与备份逻辑。
  Move queued rich-text reconciliation into the Runtime overlay, remove the stats database cycle and aggregate usage in a Worker, and share disassembler paging/backup logic.
- 图片窗口缩放控件移到标题行，编辑工具采用浮窗；支持旋转、翻转、比例裁剪、画笔/矩形/箭头/文字、撤销及复制/另存副本。JPEG 保持 JPEG，其余导出 PNG，不覆盖原文件。
  Move image zoom into the title row and editing tools into an overlay; support rotation, flips, aspect crops, pen/rectangle/arrow/text, undo and copy/save of edited copies. Keep JPEG output for JPEG sources and use PNG otherwise, without overwriting the source.
- 思考与工具叙述使用 Markdown；长工具正文限高滚动，Grep 命中突出显示，长路径可展开；浏览器画面支持 screencast 并减少过期帧积压。
  Render thinking/tool narratives as Markdown, constrain long tool bodies, highlight grep matches and reveal full paths; use browser screencast where available and avoid stale-frame buildup.
- 服务商错误可折叠或关闭，侧栏失败状态随后续成功清除；画布节点显示生成时刻与耗时。
  Make provider errors collapsible/dismissible and clear sidebar failure status after later success; show generation time and duration on Canvas nodes.

### Fixed

- 修复 Host 遗漏引用查询/附件导入转发，以及显式子代理失效后 Enter/Ctrl+Enter 误发主对话；保持失效收件人、正文和可取消状态。
  Fix missing Host forwarding for Composer references/attachment imports and Enter/Ctrl+Enter falling back to the main conversation after an explicit subagent becomes unavailable; preserve the recipient and draft until it is removed.
- 修复冷草稿粘贴和富文本丢失、模型思考档位越界、懒启动命令重复准备，以及发送回执清掉等待期间新编辑的内容。
  Fix cold-draft paste/rich-content loss, invalid draft thinking levels, duplicate lazy command preparation and receipts clearing content edited while waiting.
- 修复秘密粘贴与保存、数字 slash 绑定、工具拦截规则草稿、资源领域错误和活跃 Worker 回收；断连时清除秘密描述，Ask/BTW 纯文本回答框关闭秘密芯片。
  Fix secret paste/save, numbered slash bindings, tool-rule drafts, resource domain errors and active-worker recycling; clear secret descriptors on disconnect and disable secret chips in plain-text Ask/BTW inputs.
- 修复空或缺失配置段上的模型角色与 Web Search 保存、多工具拦截规则序列化、小写环境变量凭据保存及认证类型切换后的旧引用残留。
  Fix model-role/Web Search saves with missing or null sections, multi-tool rule serialization, lowercase environment credentials and stale credential references after changing authentication type.
- OAuth 本地注销后保留服务商撤销失败警告，自动刷新不再清掉警告；改进模型前缀匹配和 OpenRouter thinking 元数据，忽略伪造的 0.9×上下文输出占位上限。
  Retain provider revocation warnings after local OAuth logout and refresh; improve prefixed model matching and OpenRouter thinking metadata, ignoring synthetic 0.9×context output-cap placeholders.
- 修复自动压缩后轮次变更丢失、嵌套失败工具的文件变更归属，以及展开 diff 的鼠标/键盘交互；截断说明跟随当前语言。
  Preserve turn changes across automatic compaction and parent attribution for failed nested-tool file changes; restore expanded-diff mouse/keyboard interaction and localize truncation notices.
- 修复 Skills 与同类长工具正文无限撑高，保留 Markdown 和缺少 MIME 信息的技能正文解析；任务 Dock 保留文件名并缩短路径显示。
  Cap Skills and similar long tool content while retaining Markdown and parsing skill bodies without MIME metadata; preserve task Dock filenames while shortening displayed paths.
- 对空 assistant 消息、空白文本和协议占位符合并相邻工具调用；实际文字与思考内容仍分段显示。
  Merge adjacent tool calls across empty assistant messages, blank text and protocol placeholders; preserve boundaries for meaningful text and thinking.
- 修复浏览器下载覆盖、命名和通知语言、GitLab 审批与分页、项目迁移部分成功状态，以及正式 Runtime 重编号后的项目迁移兼容判断。
  Fix browser download overwrite/naming/notification locale, GitLab approval/pagination, partially completed project-move state and project-migration compatibility after the stable Runtime renumbering.
- 修复统一设置作用域、只读与忙态控制、MCP 预览重连和无标记预览提示；切换语言时保留账户、MCP、表单、Composer 及配置草稿。
  Fix settings scope/read-only/busy behavior, MCP preview reconnects and unmarked-preview hints; preserve account, MCP, form, Composer and configuration drafts across language changes.
- 修复诊断采集跨会话锁与安装回执后的写锁竞态；保留预测失败、未知查询和评测领域错误，统一 Forge 写操作刷新，并修复浏览器注册表探测和图形缓存重复释放。
  Fix diagnostic capture locks across sessions and install receipt/write-lock races; preserve prediction, unknown-query and evaluation errors, unify Forge mutation refreshes, and fix browser registry probing and repeated graphic-cache release.
- 修复 Windows 大体积 Runtime 冷启动时 daemon 在首个认证客户端连接前过早退出；用量缓存随 WAL 和本地日期变化失效，并兼容数字字符串及损坏数据行。
  Fix premature daemon exit before the first authenticated client during Windows cold starts; invalidate usage caches for WAL/local-date changes and handle numeric strings or malformed database rows.
- 历史批量取消归档保留失败项目以便重试，避免成功与失败结果被一起清空。
  Retain failed entries after bulk unarchive so they can be retried instead of clearing successful and failed results together.

## [0.2.14] - 2026-12-04

### Changed

- 模型配置按对话、生图、语音合成、转写和视频用途组织；支持用途筛选、模型独立协议与地址、请求路径提示及更清楚的连接/模型/测试保存步骤。
- Organize model setup by chat, image, speech, transcription and video purpose, with purpose filters, per-model protocols and addresses, request-path hints and clearer connection/model/test-save steps.
- 重新设计诊断、进程内存、会话维护与更新面板，改善二级页面在窄窗口中的布局。
- Refresh diagnostics, process memory, session maintenance and update views, and improve secondary-page layouts in narrow windows.
- 优化桌面窗口与 Host 启动顺序、GPU 探测及 Runtime 校验复用；加入启动过渡画面。内置 Runtime 更新为 19.2.1-studio.17。
- Improve window/Host startup scheduling, GPU probing and Runtime verification reuse, and add a startup transition. Bundle Runtime 19.2.1-studio.17.

### Fixed

- 修复 Plan 执行后 Worktree 启动选择报 Worktree session changed，导致两个选项都无法继续的问题。[#91](https://github.com/the-snowpear/omp-studio/issues/91)
- Fix both Worktree startup choices being blocked by Worktree session changed after Plan approval. [#91](https://github.com/the-snowpear/omp-studio/issues/91)
- 修复无限画布节点拖动阶梯跳动、Host 关闭竞态和过期释放错误；远端凭据流程复用 Runtime 安装服务。
- Fix stepped canvas dragging, Host shutdown races and stale release errors; reuse the Runtime installer for remote credential flows.

## [0.2.13] - 2026-12-01

### Added

- 新增无限画布与项目库：编排文本、图片、视频和音频，连接生成或转写节点；支持素材导入、录音、缩放平移、框选、复制、撤销/重做和自动保存。[使用指南](docs/canvas.md)
- Add an infinite canvas and project library for text, image, video and audio nodes, connected generation/transcription, media import, recording, pan/zoom, selection, duplication, undo/redo and autosave.
- 每张画布使用专用工作区和 Runtime 会话，生成前确认输入与模型，结果回到画布和素材库；媒体页结果可直接带入画布。
- Give each canvas a dedicated workspace and Runtime session, confirm inputs and models before generation, and retain outputs on the canvas and in the asset library. Existing media results can open in Canvas.

### Changed

- 内置 Runtime 更新为 OMP 19.2.1 / Studio patchset `19.2.1-studio.13`，提供持久化的画布去重提交与自检修复。
- Update the bundled Runtime to `19.2.1-studio.13` with durable deduplicated Canvas submissions and activation self-check fixes.

### Fixed

- 修复画布断线、切页或保存冲突后的重复提交和任务丢失；保存失败时阻止付费生成，保留部分结果，结果落盘后才释放任务，并支持删除失败重试。
- Recover Canvas jobs after lost receipts, navigation and save conflicts without duplicate submissions. Block paid generation on failed saves, retain partial outputs, release jobs after saving results, and allow failed deletion to retry.
- 统一画布任务归属与会话生命周期，继续查询时清除旧错误，后续产物保持布局顺序。
- Preserve Canvas job ownership and session lifecycle, clear stale errors on resumed polling, and retain output ordering.
- 修复 Windows Runtime 自检的 Daemon 与临时目录清理竞态，避免同一拒绝载荷每次启动重复安装，并回收旧隔离副本。[#87](https://github.com/the-snowpear/omp-studio/issues/87)
- Fix Windows Runtime smoke-test Daemon and cleanup races, avoid repeatedly installing the same rejected payload on startup, and reclaim old quarantines. [#87](https://github.com/the-snowpear/omp-studio/issues/87)
- 远端 Host 实例变化提示现在可在重连后确认关闭，不影响连接、任务或诊断状态。[#88](https://github.com/the-snowpear/omp-studio/issues/88)
- Allow remote Host restart notices to be acknowledged after reconnection without changing the connection, tasks or diagnostic state. [#88](https://github.com/the-snowpear/omp-studio/issues/88)

## [0.2.12] - 2026-11-28

### Added

- 以新的思考强度滑块在 Composer 和模型菜单中选择 Off、Low、Medium、High、Max，拖动、点击刻度与键盘操作都会保持当前会话的选择，并在切换模型后正确同步。
- The new thinking intensity slider in the Composer and model menu supports Off, Low, Medium, High and Max. Dragging, tick selection and keyboard input keep the active conversation's choice and stay synchronized when the model changes.

### Changed

- 内置 Runtime 升级到 OMP 19.2.1（Studio patchset `19.2.1-studio.4`），同步会话、Agent、模型、后台任务和工作台状态。
- Upgrade the bundled Runtime to OMP 19.2.1 (`19.2.1-studio.4`) with synchronized session, Agent, model, background-task and workbench state.
- Web 访问控制条移入设置并支持可选启用、自由拖动、底部停靠、键盘操作和每设备位置记忆；预览模式的位置操作保持本地。
- Web access control now lives in Settings and supports optional enablement, free dragging, bottom docking, keyboard actions and per-device position memory; preview positioning remains local.
- 侧栏优先展示运行中和最近完成的会话，后台标题实时刷新，未发送的草稿可从所属项目恢复；模型页支持独立保存供应商并发上限并在 Runtime 就绪时刷新目录。
- The sidebar prioritizes running and recently completed sessions, refreshes resident titles live and restores unsent drafts from their project. The model page saves provider concurrency limits independently and refreshes the catalog when Runtime is ready.

### Fixed

- 修复 Web 控制条遮挡审批卡片操作区的问题，审批按钮现在始终可见可用。 [#75](https://github.com/the-snowpear/omp-studio/issues/75)
- Fix the Web control bar covering approval actions so every approval button remains visible and usable. [#75](https://github.com/the-snowpear/omp-studio/issues/75)
- 修复“本会话允许”和“允许一次”提交失败后无法诊断或恢复的问题，保留用户输入并支持重新同步后重试。 [#76](https://github.com/the-snowpear/omp-studio/issues/76)
- Fix undiagnosable, unrecoverable failures for “Allow for session” and “Allow once”; user input is preserved and retry can resynchronize the snapshot. [#76](https://github.com/the-snowpear/omp-studio/issues/76)
- 修复思考档位关闭弹层后选中值丢失、跨会话串写，以及审批候选项和失败恢复状态不完整的问题。
- Fix thinking selections being lost after closing the popover or leaking across conversations, and restore complete approval choices and failure recovery state.
## [0.2.11] - 2026-11-25

### Added

- 独立 Web 工作台与桌面共用 Host，支持局域网 HTTPS 配对、持久设备授权、控制权接管、项目文件和 Git 操作、共享交互终端。六平台运行环境包提供 `omp-studio-web` 启动器。[使用说明](docs/web-ui.md)
- Standalone Web workbench sharing the desktop Host, with LAN HTTPS pairing, remembered devices, control transfer, project files, Git and persistent interactive terminals. The six platform environment archives include an `omp-studio-web` launcher. [Web guide](docs/web-ui.md) · [#60](https://github.com/the-snowpear/omp-studio/issues/60)
- 中英文官网提供可交互工作台演示、功能介绍、FAQ 和自动更新的安装包下载信息，并按浏览器语言选择初始页面。
- The bilingual website adds an interactive workbench demo, feature guides, FAQ and release-aware downloads, with an initial page selected from the browser language.

### Changed

- 后台任务窗口精简为单行任务卡，支持一次停止全部任务；并发停止服务时，旧列表请求不会重新显示已经停止的服务。
- Background tasks use compact single-row entries and support stopping all tasks. Stopping services concurrently no longer lets stale list responses bring completed entries back.

### Fixed

- 大型 Mermaid 图表可从正文打开独立图表浮窗，按原尺寸阅读，支持滚轮缩放、拖动平移、适应窗口和查看源码；沿用工作台的停靠、最小化、最大化和 Pin 独立窗口操作。 [#72](https://github.com/the-snowpear/omp-studio/issues/72)
- Large Mermaid diagrams open in a diagram window at actual size, with wheel zoom, drag to pan, fit-to-window and source view. Diagram windows use the workbench's docking, minimize, maximize and Pin controls for native windows. [#72](https://github.com/the-snowpear/omp-studio/issues/72)
- 窗口化模式下 `/new`、新会话快捷键和菜单在当前窗口开始新会话，保留窗口布局、正在运行的终端和打开文件的未保存编辑。新窗口的布局继承默认开启，并支持无项目时沿用当前连接最近布局；已有保存的开关值保持。 [#73](https://github.com/the-snowpear/omp-studio/issues/73)
- `/new`, the new-session shortcut and menu now start a conversation in the current window while preserving its layout, running terminals and unsaved file edits. New windows inherit layouts by default, including the connection's last layout when no project is selected; saved preferences are preserved. [#73](https://github.com/the-snowpear/omp-studio/issues/73)
- 输入框命令菜单在确认、Tab 补全、ESC 或点击外部后保持关闭；输入空格、换行或移出命令 token 也会关闭，继续输入和重新聚焦不再反复弹出。 [#74](https://github.com/the-snowpear/omp-studio/issues/74)
- Composer command completion stays dismissed after selection, Tab, Escape or an outside click. Spaces, newlines and moving the caret outside the command token close it; continued typing and refocusing no longer reopen it. [#74](https://github.com/the-snowpear/omp-studio/issues/74)
- 移除显示器后，完全位于屏幕外的独立窗口回到工作台；Windows 远端上传在 SFTP 和 SCP 不可用时保留 SSH 流式传输路径。
- Native windows entirely outside the remaining displays return to the workbench. Windows remote uploads retain SSH streaming when SFTP and SCP are unavailable.
- 修复共享 Host 终端继承 Electron 启动开关的问题，避免从终端启动 Electron 应用时进入 Node 模式；文件浏览器继续使用桌面系统返回的实际快捷目录，包括已重定向的下载等目录。
- Shared Host terminals no longer inherit Electron launch switches that could start Electron apps in Node mode. File browser shortcuts continue to use the desktop's actual system folders, including redirected Downloads and other locations.

## [0.2.10] - 2026-11-23

### Added

- 右键项目行或点击「⋯」可打开项目菜单，从中打开该项目的终端或移除项目。默认保留会话，重新打开原目录后可查看历史。也可选择永久删除该项目的活动会话、归档会话和关联的托管产物。 [#68](https://github.com/the-snowpear/omp-studio/pull/68)

### Changed

- 权限菜单注明工作区模式会自动允许读写工具，普通终端命令通常仍需审批。
- 更新中英文 README 的工作台演示、Agent Hub 星图截图和 SSH 工作区说明。 [SSH 工作区](docs/ssh-workspaces.md)

### Fixed

- 模型选择器的长名称和完整 `provider/model` 标识可在窄菜单中换行，具体思考档位收进图标提示。 [#69](https://github.com/the-snowpear/omp-studio/issues/69)
- 同一轮里连续调用 Bash 时，即使模型重复使用临时调用 ID，工具卡片收到各自的结果后也会立即结束加载状态。 [#70](https://github.com/the-snowpear/omp-studio/issues/70)
- 切换项目后，已打开的对话仍按各自的工作区查询历史和绑定会话。批量删除项目会话时，Host 会停止活动会话的 Runtime Worker，并在处理完成后返回结果。清理未完成时，界面会显示已处理的数量并保留项目记录。
- SSH 恢复时以最新状态更新界面。远端文件完整下载后才替换目标文件，中断时保留已有副本。
- Runtime 启动或重连期间，输入预测会暂时收起提示，输入框可继续使用。 [#68](https://github.com/the-snowpear/omp-studio/pull/68)
- Windows 安装向导会在安装目录写入完成后收到完成通知，修复完成页偶尔读不到目录的问题。

## [0.2.9] - 2026-11-22

### Added

- 将侧栏会话、对话窗口或 Explorer 项目拖到输入框，在落点插入引用胶囊。胶囊可以在草稿里重排或移到另一个输入框，也可以把有来源的会话或可打开的文件拖出为窗口。

### Changed

- 子 Agent 的像素头像统一用于对话、悬停预览、名册及停靠窗口。子 Agent 对话增加头像快速切换，输入框沿用主对话样式。
- 调整 Plan 紧凑卡的正文滚动与底部渐变。切换主题时，新主题从触发位置展开，并遵循系统减弱动效设置。

### Fixed

- 修复项目行「⋯」按钮无法打开项目操作菜单。 [#63](https://github.com/the-snowpear/omp-studio/issues/63)
- 减少子 Agent 运行时编排窗口的闪烁。打开 Agent 详情后，仍可切换编队、时间线和星图，切换时收起详情。 [#64](https://github.com/the-snowpear/omp-studio/issues/64) · [#65](https://github.com/the-snowpear/omp-studio/issues/65)
- 恢复 Worktree 启动确认期间的键盘编辑。创建并进入 Worktree 或留在当前工作区时，操作会使用当前 Runtime 会话，启动检查遇到会话切换会重试。 [#66](https://github.com/the-snowpear/omp-studio/issues/66) · [#67](https://github.com/the-snowpear/omp-studio/issues/67)
- 修复对话中的 Markdown 文件引用有时打不开的问题。打开时确认路径，并按文件或目录进入对应视图。
- 从子 Agent 卡片移到悬停预览时，预览保持打开并可滚动。右侧工具区可以随窗口加宽。
- 文件胶囊拖放会校验来源工作区，文件窗口打开失败时保留原胶囊。拖动会话引用时保留已选摘录。


## [0.2.8] - 2026-11-22

### Added

- 工作台侧栏和会话历史可直接删除会话。历史页的「已归档」筛选支持分批加载、多选和批量删除，显示逐条处理结果，并保留产物库中的托管产物。单条删除可选择同时清理托管产物。
- 可以从对话或会话历史复制会话 ID，再粘贴到输入框生成引用。打开引用可查看来源与最近保存的消息，按需选取最多六条摘录随消息发送。
- 文件窗口内置 `.xlsm`、`.xlsb` 和 `.ods` 预览。表格可用方向键、Home / End、Page Up / Down 导航，按住 Shift 扩展选区并复制，支持 Excel 行列上限内的稀疏数据。可选 Office 组件增加 `.docm` 和 `.pptm` 预览，转换时禁用宏。

### Changed

- 桌面与 Web 对话为等待、思考、回复、重试和工具执行显示专用活动图标，遵循系统的减弱动效设置。Advisor 多条审阅意见按批折叠，含阻断问题的批次默认展开，可复制整批意见。手动展开状态在新消息、语言切换和虚拟滚动时保持。 [#58](https://github.com/the-snowpear/omp-studio/issues/58)
- SSH 与 WSL 的连接、认证和准备对话框展示目标、安装目录、网络选项及准备阶段。SSH 文件传输显示远端实际接收进度，校验文件大小与 SHA-256，根据目标系统选择传输方式并在可重试的失败后回退。 [SSH 工作区](docs/ssh-workspaces.md)

### Fixed

- 批量删除时跳过已取消归档的会话。原生统计或产物清理只完成一部分时，界面会报告残留。
- 修复 SSH 密码认证在 SFTP 批量传输中失效，以及预览连接未沿用所选端口、网络策略和安装目录的问题。
- 修复表格超大选区复制可能卡住预览、CSV 更新后跳失选区，以及 Office 更新期间收尾的转换可能清掉新组件的问题。Office 缓存清理保留仍被文件窗口使用的 PDF。
- 修复演示对话实时切换语言时，已展开的 Advisor 批次重新折叠的问题。

## [0.2.7] - 2026-11-20

### Added

- Plan 评审支持 Markdown 源码与实时预览联动定位、调整编辑区高度、查找替换和按章节批注。收起、重新展开或切换界面语言时保留草稿、撤销历史、光标和批注；批准、请求修改或保存退出前先保存正文，失败时保留现场并显示原因。
- 会话本地文件与完整工具输出使用可停靠的独立浮窗。`/local` 可定位文件，Markdown 支持源码、预览与分栏视图，文本支持查找、跳转、换行和字号调整；日志保留 ANSI 颜色与跨页样式，并标记常见日志级别。
- 反汇编工作台接入 OMP 19 的统一反汇编器，支持 IDA Pro、Ghidra、自动选择及头部元数据模式，提供快捷卡、数据库浏览、查询与带预览的编辑入口。

### Changed

- 内置 Runtime 升级到 **OMP 19.0.1（`19.0.1-studio.1`）**。同步原生 Plan、Ask、后台交接、Daemon、Agent 等待关系和工作树状态，移除上游已删除的 Seance 入口。 [迁移报告](docs/migrations/omp-19.0.1.md)
- Ask 表单采用连续折叠布局，选项附注可带图片；主输入框以 `?` 发起 BTW，回答可在时间线便签和 BTW 面板继续处理。
- 模型菜单增加供应商筛选与 `provider/model` 搜索；同步 Kiro 多账号、Claude 订阅信息、Live 端点与音色设置，并区分会话辅助调用与评判模型用量。
- 减少流式对话的重复拷贝与代码块重绘，优化大型评测报告翻页、3D 模型法线与贴图处理、会话切换和工作台空闲开销。 [实测方法与适用范围](docs/reviews/runtime-performance-2026-11-19.md)

### Fixed

- 修复后台交接结束后误切换会话，以及会话文件目录、完整输出链接与当前会话关联不正确的问题。
- 资源浮窗按会话区分焦点与内容宿主；重复打开文件时保留未保存草稿并确认后再切换，避免跨会话浮窗互相抢焦点。
- 修复文件编辑器在内容更新、只读状态变化或语言切换时重建编辑状态的问题，并保留预览文件的本地修改。

## [0.2.6] - 2026-11-20

### Fixed

- 补齐桌面安装包中的手机访问 HTTPS 证书依赖，修复 0.2.5 启动时的 `ERR_MODULE_NOT_FOUND` 崩溃。 [#50](https://github.com/the-snowpear/omp-studio/issues/50)

## [0.2.5] - 2026-11-20

### Added

- Windows 桌面端可在空白对话的「工作位置」中选择 WSL 2 发行版和项目目录。Agent、Git 和终端在发行版内运行，可以从 Windows 资源管理器或支持 WSL 的 VS Code 打开项目。发行版重启后，Studio 会尝试恢复连接并提示 Host 实例是否更换。 [WSL 工作区](docs/wsl-workspaces.md)
- 桌面设置新增「手机访问」。在同一局域网内信任证书并扫码配对后，可以打开所选本地项目中的已有会话，阅读消息、继续对话、停止当前回合或处理单次工具审批。 [手机访问](docs/mobile-access.md)

### Changed

- 内置 Runtime 更新为 `18.20.2-studio.15`，支持在会话中显示 Advisor 审阅意见。

### Fixed

- 修复切换项目时会话行被搬到新选的项目下、同一个会话在两个项目里各显示一行、且在重启应用前不会消失的问题。
- 修复对话和 Markdown 预览里的文件路径链接。确认缺失的路径显示为普通文字，目录在文件浏览器中定位，网络路径在点击后访问。
- Advisor 审阅意见按发生顺序显示在桌面和手机对话中，包含已记录的顾问名称和严重程度。重开保存了意见的会话时仍可查看，桌面端复制时也会带上来源。 [#46](https://github.com/the-snowpear/omp-studio/issues/46) · [#47](https://github.com/the-snowpear/omp-studio/pull/47)
- 恢复原生提问表单的分页，支持拖动调整提问卡片高度。
- OpenCode Go 和 Zen 在「原生登录与凭据」中配置 API Key，并可核对授权模型目录。

## [0.2.4] - 2026-11-18

### Changed

- 缩短工作区内切换会话时的等待，保留各会话的草稿、滚动位置和已展开内容。重新打开近期会话时优先复用已加载首屏。
- 减少对话流式输出期间的重复渲染、重排和语法高亮工作，归档读取复用索引，关闭会话时回收相关终端资源。
- 开发环境的生产预览会复用输入未变且文件完整的构建产物，启动时继续验证 Runtime 签名和身份。
- 内置 Runtime 更新为 `18.20.2-studio.14`。

### Fixed

- 保存自定义提供商或模型时，保留数字形式、含引号或 YAML 特殊字符的字符串凭据，修复重复编辑后对话模型列表丢失自定义模型的问题。 [#42](https://github.com/the-snowpear/omp-studio/issues/42) · [#43](https://github.com/the-snowpear/omp-studio/pull/43)
- 用户消息中的 Markdown 链接始终带下划线，在深浅主题、键盘聚焦及选中文本时保持可读。 [#45](https://github.com/the-snowpear/omp-studio/issues/45)
- 修复会话归档失败回滚时可能丢失原会话、下次启动被误判为更新失败、以及空闲会话无法按预期回收的问题。
- 修复二级页面的审批、提问和表单有时不可见，以及多窗口重复执行快捷键的问题。切换界面语言时保留正在填写的草稿和连接。
- 修复预览数据可能写入真实偏好、关闭未保存的文件时对话框卡住，以及中文输入补全斜杠命令时可能清除已附加图片的问题。
- 评测图片导入仅使用评测目录内的有效文件。Runtime 修复了流式任务异常结束后可能出现的未处理错误。

## [0.2.3] - 2026-11-18

### Added

- Linux x64 桌面客户端（`AppImage` 与 `deb`）接入应用内差分更新：支持在「设置 → 更新与维护」自动检查、验签、后台差分下载与重启更新；`deb` 经系统 polkit 授权后由 `apt` 安装，不受外部包升级干扰，新版启动失败时自动尝试回滚至上一版本。0.2.2 及之前的 Linux 安装需先手动安装一次本版安装包以启用后续应用内更新。详见 [Linux 客户端说明](docs/linux.md#更新与卸载)。
- Agent Hub 的「代理」页新增「指挥台」名册视图，排在「平铺 / 按父代理」之前，每次进入 Agent Hub 都先打开指挥台。左侧是指挥台的编队、时间线、星图和通讯，读取与工作台指挥台同一段运行记录；右侧仍是 Hub 详情，两边共用选中项，停止、恢复、发消息和 BTW 沿用 Hub 现有的确认与权限。详见[停靠说明](docs/workbench-docking.md#agents-与子-agent-对话)。
- Agent 之间的消息接入了真实数据（内置 Runtime 升至 `18.20.2-studio.8`）。Agent Hub 详情的「消息」标签按时间列出所选 Agent 发出和收到的消息，包括 `@` 的对象、回复的原文和进度标记；点对方的名字会切到那个 Agent。指挥台的「通讯」视图和星图连线也改用同一份真实记录，一次广播合并为一条。消息从各 Agent 会话里已经送达的记录读出，因此停驻、结束的 Agent 和重启后的历史也能看到；旧 Runtime 会显示「读不到 Agent 间通讯」。
- 模型配置从供应商接口拉取可用模型后，支持按名称或 ID 搜索、按「全部 / 新增 / 待匹配 / 已选」筛选与批量勾选；命中多个内置目录项的模型可直接切换目录匹配以自动补全推荐参数。

### Changed

- 选择性提交面板里的参与 Agent 和每个改动片段的归属，改用与指挥台一致的像素头像：同一个 Agent 在指挥台、Agent Hub 和提交面板里是同一张脸，主代理带皇冠，仍在运行的睁眼。人工或未知来源的改动仍显示人像图标。
- 重新设计 Agent Hub 的右侧详情面板（Agent 档案）。
  - 头部依次是父代理入口、与指挥台一致的像素头像、唯一的状态标签、运行时长、模型（回退模型琥珀色标出），以及按状态出现的操作：「打开对话」合并了原来的「打开」和「发消息」；「恢复」只对停驻的代理出现，「释放」只对已结束的代理出现。
  - 标签栏改为下划线式，每个标签有各自的图标；「后台任务」和「消息」标签显示数量角标。切换标签时内容按方向交叠过渡。
  - 概览分为当前、任务、用量（数据格加上下文条）、谱系、产物与变更；「模型与思考」和「技术信息」收进底部的折叠节。
  - BTW 铺满整个面板。
  - 列表视图下详情列固定在视口内，长列表滚动时不会跟着滚走；对话面顶栏显示当前代理。
- 新建但尚未发送消息的空白对话保持欢迎引导界面，并在主动展开前默认收起右侧工具栏；左侧导航栏「工作台」入口换用分栏工作台图标。
- 渲染层新增独立的官网实时演示嵌入模式（`website-embed.html`，不进入桌面安装包），官网改版并直接嵌入可交互界面；生产预览隔离运行目录且不再随源码改动自动刷新。

### Fixed

- 配置更改审批按「允许一次」或「本会话允许」绑定确认凭据，修复点击批准后提交失败、最终超时的问题（[#32](https://github.com/the-snowpear/omp-studio/issues/32)、[#33](https://github.com/the-snowpear/omp-studio/pull/33)）。
- 工作区模型列表与刷新操作先连接当前 Runtime，避免已配置模型一直显示未验证、对话模型列表为空或刷新本地缓存无法完成（[#33](https://github.com/the-snowpear/omp-studio/pull/33)）。
- 会话标题已内嵌 emoji 和短码时不再额外绘制一份标签，避免工作区、侧栏和历史会话标题重复显示（[#34](https://github.com/the-snowpear/omp-studio/issues/34)、[#35](https://github.com/the-snowpear/omp-studio/pull/35)）。
- 未初始化的客户端首次提交命令前建立回执订阅，修复模型配置、子代理开关及同类操作已生效却一直等待、需手动刷新才显示的问题（[#36](https://github.com/the-snowpear/omp-studio/issues/36)、[#37](https://github.com/the-snowpear/omp-studio/pull/37)）。
- 启动时识别失效工作区并回退到有效项目；诊断页可重新选择项目、新建对话或清除失效记录。清理前保存注册表副本，保留项目文件和历史会话，避免旧安装目录与保存的失效会话阻断恢复（[#31](https://github.com/the-snowpear/omp-studio/issues/31)、[#39](https://github.com/the-snowpear/omp-studio/pull/39)）。
- 对话模型目录从当前会话的 Runtime 读取，避免项目共享上下文返回空目录或串用其他会话的授权模型；保留辅助读取等待正文呈现的调度（[#38](https://github.com/the-snowpear/omp-studio/issues/38)、[#40](https://github.com/the-snowpear/omp-studio/pull/40)）。

## [0.2.2] - 2026-11-16

### Added

- 新增 Linux x64 桌面客户端，提供 AppImage 和 deb 安装包。以 Ubuntu 24.04、glibc 2.39 和支持 AVX2 的 x64 处理器为基线；安装包内含 Runtime 和原生终端。Linux 桌面手动下载安装包升级，Runtime 仍可在应用内更新。详见 [Linux 客户端说明](docs/linux.md)（[#5](https://github.com/the-snowpear/omp-studio/issues/5)、[#22](https://github.com/the-snowpear/omp-studio/pull/22)）。
- 新增[文件浏览器](docs/file-browser.md)，可浏览本机或 SSH 目标上的项目外文件。支持树、列表和分栏视图、固定文件夹、筛选，以及在内置窗口中打开和编辑文件；本机还可使用系统打开方式和回收站。
- SSH 工作区终端可以附加 tmux 3.2 及以上版本的会话，查看窗口和分屏、调整布局、隐藏窗口以及断线后重新附加。退出 Studio 会分离连接，远端会话继续运行。详见 [tmux 使用说明](docs/tmux.md)。
- Agents 放到侧栏、底栏或浮窗后有了新的指挥台：可以按派生关系查看编队，在时间线回看本次运行中记录的状态，也可以用星图查看 Agent 之间的层级。选中 Agent 后可查看详情、打开对话或发起 BTW；停止和恢复沿用现有的确认与权限。Agent 间通讯暂未接入真实消息。
- 新增四档界面光效：关闭、柔和、标准和绚丽，可在外观设置中调整。
- 接入 OMP 18.20.2 的选择性提交和输入历史，以及模型授权目录、Antigravity 就绪状态、Provider 政策和 Benchmark 账户选择。选择性提交支持先查看选中的文件和改动，再确认提交。详见 [18.20.2 适配交接](docs/migrations/omp-18.20.2-frontend-handoff.md)。

### Changed

- 内置 Runtime 升级到 **OMP 18.20.2（`18.20.2-studio.5`）**，包含 18.19.0 的适配。Windows 上的 Antigravity CLI 使用 Runtime 自带的 MCP relay，不再需要手动安装 `nc`；模型可用性以当前 Runtime 返回的结果为准。详见 [18.20.2 迁移报告](docs/migrations/omp-18.20.2.md)和 [18.19.0 迁移报告](docs/migrations/omp-18.19.0.md)。
- Agent 提问使用原生表单，支持题组、图示、「其他」和选项附注；折叠、放大或翻页时保留草稿。Agent Hub 可以创建分步任务，并在详情中查看每组进度。
- GitHub Actions 按运行、作业和步骤展示状态、耗时及失败日志。模型角色可以关联、编辑系统模板；账户页显示可获得的用量和兑券信息，未报告的用量保留为未知。
- 内置浏览器支持新开原生页面，并查看 Console、Network 和下载；会话维护新增移除供应商回放信息的操作。
- Changes 只展示实际应用的文件和改动，部分编辑被拒绝时会提示。搜索设置新增 Sofya 凭据和 Hacker News 站内搜索入口。
- 可撤销的退出会先询问 Runtime 的关闭钩子，再停止 Worker。

### Fixed

- 富文本粘贴等待图片读取时保留插入位置和段落顺序；支持内嵌 SVG，嵌套表格不再重复插入内容。
- Bash 审批规则编辑保留项目和路径作用域。选择性提交不会让迟到的预览覆盖当前选择，也会释放取消的草稿准备；提交标题长度与 Agent 范围沿用原生规则。
- 历史会话原目录不存在时，可以选择已有工作区恢复；启动失败时保留原有 Worker 和活动工作区。删除会话时清理原生历史与统计，并在只能部分清理时说明结果。
- 已保存会话在流式输出期间可以 Fork；分支切换和异步命令不会把旧输入送到新会话。聊天模型列表不再混入 Judge 模型。
- 输入历史删除失败后保留错误原因；语言切换时更新历史和删除警告，独立窗口中的历史弹层保持在所属窗口。
- 普通终端识别到 `tmux -CC` 控制序列时，不再无限缓冲，会显示提示和退出按钮；其他 DCS 和 Sixel 输出继续正常处理。
- 补齐工作台、对话、模型、浏览器、文件、SSH 和预览的英文文案；切换语言时同步已连接的 Runtime 与远端 Host，并刷新相关缓存。图片显示标签随语言变化，历史引用格式保持兼容。
- 手动检查更新失败时显示原因，不再仅凭本地状态误报已是最新；Worktree 创建成功但打开失败后，可以在当前会话视图中重试打开已创建的目录。
- 将对话浮窗拖过项目列表时，不再把列表误判为侧栏工具停靠区。

## [0.2.1] - 2026-11-14

本次是 0.2.0 的使用阻断修复版，内置 Runtime 更新为 `18.18.0-studio.2`。升级需要完整桌面更新，确保输入预测的桌面端修复与 Runtime 修复一起生效。

### Fixed

- 修复新对话的第一条消息被误报「发送期间已切换会话」而取消、草稿退回输入框：新草稿接管自己 `session.create` 刚建出的会话不再算作切换；真正切到其他对话时仍会取消发送。
- 修复上述失败后发送按钮一直禁用：新草稿打开时拿到的空能力清单在 Runtime 接入后不再沿用，收到 `runtime.changed` 后改为向 Host 重新读取。
- 从历史打开、尚未连接 Runtime 的对话不再显示红色「Runtime 不可用」：没有任何失败记录时改为中性提示「Runtime 未启动 · 发送消息时会自动连接」，并提供「立即连接」；真正的启动失败仍显示红色告警。
- 冷会话可在首条消息前选择模型：新对话按所选模型启动，历史对话携带所选模型恢复；连接期间保留输入框草稿，当前模型仍以 Runtime 快照为准。
- 修复鼠标移入再点击「更多模型」会把刚展开的模型列表关闭的问题；点击保持列表展开，仍可通过移出、Esc 或菜单外点击关闭。
- 独立会话启动失败时保留实际失败原因，重试成功后清除；旧能力读取结束不再打断新 Runtime 的刷新请求。
- 修复项目包含会话启动的后台服务时，「后台任务」面板反复弹出「操作执行失败 / Runtime command failed」：合法服务记录的 `ownerId`、`pid`、`previewUrl` 不再被过期的结果字段白名单拒绝。沿用单处输入校验，预览地址仍在启动服务时检查。
- 修复输入预测无法挂载、输入框下方显示「Invalid prediction fields」：桌面端接受 Runtime 返回的 v2 预测通道（带 `protocolVersion: 2`），拒绝其他协议版本。
- 修复侧栏中当前激活的项目收起后再也无法点开：点击已激活项目时不再跳过展开，并同时加载该项目的会话列表。
- 修复本地 Runtime 工件生成器忽略 `--signing-key` / `--key-id` 参数的问题：命令行指定的签名文件和身份现在会正确生效；CI 原有的环境变量传参方式保持兼容。

## [0.2.0] - 2026-11-13

如果说 `0.1.x` 的 OMP Studio 还算是一个「长得挺规矩的单栏聊天控制台」，那 `0.2.0` 基本就是把承重墙拆了重装了一遍。

在这个跨版本大更新里，我们把单栏工作台改造成了支持自由拖拽、分屏吸附与多显示器独立窗口的桌面工作台；顺手造了一台不污染 Git 历史的「工作区时光机」（Time Travel）；把内置浏览器和文件查看器变成了真正能干活的生产力工具；并将底层引擎跨代升级到了 **OMP 18.18.0（`18.18.0-studio.1`）**。

更重要的是，塞进这么多东西之后，首屏加载反而比以前更轻了。

### 核心亮点

#### 1. 工作台「拆墙」：多窗口、自由停靠与分屏吸附

以前切个会话就像电视换台，看一眼别的对话就得把当前画面切走；工具面板也各占各的坑，挪不动。现在，对话和工具共用同一套窗口系统：

- **对话随便拖**：从左侧列表把会话往外一拽就是独立浮窗，支持多场对话并排对照。拖到边缘自动预览半屏或四分之一屏吸附，悬停最大化按钮还能直接选「左右 2:1 / 三列 / 四宫格」等六种布局模板；按住 `Ctrl`（macOS 为 `⌘`）可随时反悔暂停吸附。
- **工具随便搬**：Git、Terminal、Changes、Agents、Browser 等工具可以在左栏、右栏、底栏、对话工具区和浮窗之间自由迁移或合并成标签组。面板拉宽或最大化时会自动切换为「宽屏双栏版式」（例如 Changes 左列文件、右列完整 Diff），缩回侧栏又乖乖变回紧凑模式。
- **钉上副屏与胶囊收纳**：桌面版支持把任何对话或工具浮窗 Pin 成真正的系统独立窗口，直接扔去副屏或置顶。最小化后的窗口会变成可自由拖动摆放的小胶囊；重启应用后布局、草稿与终端状态原样奉还。
- **防迷路指南**：怕老用户一升级找不着北，首次进入 0.2.0 会弹出一段 8 步低保真交互动画教程。老实看完一遍就能关掉，之后随时可以从「帮助 → 使用教程」重温。详见 [工作台停靠说明](docs/workbench-docking.md)。

#### 2. 真正的「后悔药」：Time Travel 工作区时光机

Agent 改代码改嗨了、或者聊到第五轮发现方向歪了，以前想退回三轮前的状态往往得自己去翻 Git 甚至手搓 `reflog`。

- **按回合存快照，不碰 Git**：开启 Time Travel 后，每轮对话前后会自动对工作区打下检查点（哈希去重 + 压缩存储），完全独立于 Git，不提交代码、不乱动 `HEAD` 和暂存区。
- **三种反悔姿势**：在历史时间线里可以选**只恢复代码**、**只恢复对话分支**，或者**两者一起恢复**。动手前会明确列出即将新增、覆盖和删除的文件清单。
- **给后悔药再买一份保险**：每次执行恢复前，系统会自动生成一份「恢复前备份」挂在时间线里——万一发现退错了版本，还能再退回来。功能默认关闭，在会话页或设置中阅读代价说明后即可开启。详见 [Time Travel 说明](docs/time-travel.md)。

#### 3. 聊天内置原生浏览器：人机同屏、指哪打哪

内置浏览器不再是只能干瞪眼的旁观小窗，而是直接并入工作台标签行的原生网页（支持多标签、持久登录空间、独立权限与下载管理）：

- **「Agent | 我」一键交接方向盘**：Agent 操作网页卡在登录页或复杂交互？点一下工具栏的「我」即可接管控制权，网页四周亮起主题色细框，你直接输入、滚动、点按钮；搞定后再点「Agent」把控制权交回去，不打断其它任务。
- **指着元素提修改**：不用再苦口婆心地跟 Agent 描述「右上角往下数第二个蓝色按钮偏左了」。开启「选择页面元素」直接点网页上的目标，它的 DOM 路径、文本和区域截图会自动打包成引用胶囊塞进输入框。
- **原生 WebMCP 与后台省电**：接入原生 WebMCP 控制器；网页标签隐藏且闲置满 30 秒后自动进入后台节流（但只要有 Agent 操作、音视频播放、下载或打开了 DevTools，就绝不偷懒装死）。详见 [浏览器使用说明](docs/browser.md)。

#### 4. 通用工作台文件查看器：少切几次外部编辑器

在文件树或对话里点文件路径（包括行内代码里的 `src/main.ts:42`），现在会直接在工作台打开文件窗口，本地与 SSH 远端共用同一套读写链路：

- **代码编辑与外部冲突保护**：支持语法高亮、查找替换、行号旁实时显示 Git 增删改色条，一键切换统一/并排 Diff，选中代码即可 `@ 添加到对话`。当源文件被 Agent 或外部程序改动时，编辑器会护住你的本地未保存草稿，让你从容选择对比、重新加载或覆盖。
- **多格式开箱即看**：直接预览 Markdown（源码/分栏同步滚动）、PDF、图片、音视频与 Excel/CSV 表格。
- **克制的 Office 预览组件**：如果你确实需要在里面看 Word 和 PPT，可以在「设置 → 更新与维护 → 可选组件」里按需安装独立的 Office 预览组件——我们没有为了它给主程序安装包平白塞进几百兆体积。详见 [文件查看器说明](docs/file-viewer.md)。

#### 5. Runtime 跨代升至 OMP 18.18.0

跨越上游 8 个版本、2,100+ 次提交的运行时大合流（详见 [18.18.0 迁移报告](docs/migrations/omp-18.18.0.md)）：

- **Worker 子 Agent 与任务治理**：子代理支持运行在独立 worker 线程（第 9 个并发子代理起自动进入工作线程），支持任务文件（`taskFile`）及受原生配置约束的单次精确模型与 effort 选择；子代理账号策略直接并入详情页统一保存。
- **排队压缩与中途互动**：不用干等当前回合结束就能把「上下文压缩」排进队列；对话支持 `out://` 中途回复；BTW 旁路问答支持将回答直接注入主对话（运行中 steer、空闲时 prompt），支持中止后继续追问与粘贴图片路径。
- **输入预测与按住空格听写**：Composer 一次预测可给出最多 4 条候选，按 `Tab` / `→` 仅填入草稿不误发；工作台与 BTW 支持点击或按住空格语音听写，光标处直接插入并可撤销，断网或切走页面也能保住内存录音。详见 [语音输入说明](docs/dictation.md) 与 [BTW 使用说明](docs/btw.md)。
- **硬核可观测性**：新增原生 Shell Raw/Pseudo 可视化与时间轴回放、Context 提示缓存冷热与保温详情、作业用途说明、Bash 精简统计，以及 Eval JSON 树展开与内核重启提示；对话工具区新增 **Environment 卡片**，一眼看清项目路径、执行位置、Runtime 版本、分支与未提交变更。
- **模型、语音与评测生态**：内置 4,963 个模型的注册表目录；补齐 Mistral Vibe / Devin 登录、Modular Cloud、Keenable、Hindsight 全局记忆、手动 Skills；Web/SSH 环境支持通过浏览器 WebRTC 使用实时语音；电脑操控（Computer Use）与评测工作区（Ratchet 最佳版本差异导出、历史对比）同步升级。

#### 6. 性能、动效与架构瘦身

功能翻倍通常意味着变卡，所以我们专门花了一轮时间把膨胀的苗头摁了下去：

- **首屏减负与按需加载**：首页、历史、统计、教程以及 Git、上下文查看器、Computer、本地文件编辑器全部改为首次打开时才加载，首屏静态 JS 体积缩减约 27%；打包产物剔除调试映射与非目标架构 PTY 文件。
- **切换会话与打开历史不再顿挫**：会话归档解析搬进共享 Worker，切换会话优先展示热缓存并锁死阅读位置锚点；Time Travel 时间线改读轻量摘要（200 个检查点场景下列表内存峰值下降 93%）；历史缩略图按当前消息分页读取，删会话时不再憨厚地先把所有图片读进内存；超过 8 MiB 的巨型会话依然能正常查看标题和翻页。
- **全界面动效收口**：页面切换、标签滑动、弹层升降与菜单入场统一为同一套节奏；切换明暗主题改为整窗一次平滑溶解，不再看着各个色块排队变色。开启「减少动效」或处于低配档位时，彻底停用逐元素过渡，点击响应干脆利落。

---

### Added

- **工作台交互教程**：首次进入 0.2.0 时弹出，用 8 段低保真动画演示工作台布局、拖出对话窗口、吸附分屏、停靠工具、标签／窗口／对话互相拖放吸附、对话工具区、独立窗口及常用快捷键；首次需看完全部步骤才可关闭，之后可从「帮助 → 使用教程」随时重看。
- **Time Travel 工作区时光机**：会话历史按回合保存工作区快照，预览文件变化后可恢复代码、对话或两者，并保留恢复前备份和后续会话分支。功能默认关闭，会话页可在阅读代价与风险后开启；设置支持保留期限、排除规则、存储清理与远程同步。详见 [Time Travel](docs/time-travel.md)。
- **OMP 18.18.0 核心能力**：接入 worker 子 Agent、任务文件与受原生配置约束的单次模型选择、排队压缩、历史重命名/置顶/占用查询、中途回复、BTW 注入和最多四条输入预测。
- **Shell 回放与深度可观测性**：对话新增原生 Shell Raw/Pseudo 回放、提示缓存状态、作业用途/说明、工具精简统计、Eval JSON 与内核重启提示；扩展链接交回所属扩展，正文继续由 React 渲染。
- **实时语音、WebMCP 与模型生态**：Web/SSH Live 使用浏览器 WebRTC 音频；本地语音准备显示组件进度和重试。托管浏览器接入原生 WebMCP，模型与设置补齐 Mistral/Devin 登录、Modular/Keenable、reasoning 映射、手动 Skills 和全局记忆。详见 [18.18.0 迁移报告](docs/migrations/omp-18.18.0.md)。
- **通用工作台文件查看器**：文件树和对话中的文件引用可在通用工作台窗口打开，支持文本编辑、Markdown、PDF、图片、音视频与 Excel/CSV；本地及 SSH 文件共用读取与保存链路。Word/PPT 使用设置中主动安装的可选 Office 预览组件，默认不随主程序打包。详见 [文件查看器说明](docs/file-viewer.md)。
- **多窗口工作台与自由停靠**：支持并排对话和独立对话窗口；工具浮窗可固定在工作区、跨页面保留、独立显示或置顶，重启恢复布局，移动窗口保留草稿和终端状态。详见 [工作台停靠说明](docs/workbench-docking.md)。
- **聊天内置原生浏览器**：支持原生网页、多标签、人工与 Agent 控制交接、DevTools、元素截图引用、持久登录空间、下载与网站权限。网页链接可在聊天内打开，应用重启按需恢复标签。详见 [浏览器使用说明](docs/browser.md)。
- **电脑工作区（Computer Use）增强**：支持动作与截图联动、历史画面、按会话停止与显式继续、只读界面结构和诊断；图片查看器支持原始尺寸、缩放、平移与保存。详见 [电脑操作说明](docs/computer-use.md)。
- **评测工作区与 Ratchet 导出**：支持原生配置、指令遵循评测、后台执行、自动留存、历史对比及 Ratchet 最佳版本差异导出。详见 [评测说明](docs/evaluation.md)。
- **语音输入与按住空格听写**：工作台与 BTW 支持点击和按住空格听写、设备与模型检查、光标位置插入和撤销，以及失败或离开后的内存录音恢复。默认只填草稿，不自动重试云端服务。详见 [语音输入说明](docs/dictation.md)。
- **BTW 旁路追问与带图分支**：支持中止或失败后继续追问、图片路径粘贴、历史图片回显、带图分支和阅读快捷键；子代理复用同一界面并隔离历史。详见 [BTW 使用说明](docs/btw.md)。
- **对话工具区 Environment 卡片**：集中显示项目地址、执行位置、Runtime 版本、Git 分支和未提交变更；地址仅用于显示，文件访问仍由 Host 按工作区解析。
- **可折叠主导航**：统一提供工作台、首页、会话历史、能力中心、模型配置和设置入口，并整合更新提示、头像及环境菜单。

### Changed

- **次级页面按需加载与快照/缩略图减负**：首页、历史、统计和教程内容按首次打开加载；长会话缩略图按当前消息读取，删除时不再读回图片内容。Time Travel 时间线使用轻量摘要，捕获和恢复仅读取所需的完整快照，旧检查点首次访问时建立摘要缓存。
- **官网帧窗口与补丁字节稳定性**：官网滚动序列采用邻近帧窗口，限制在途加载并释放离开后的位图；性能采样只清理自身隔离进程，Runtime 接缝补丁在不同 Git 历史或配置下保持字节稳定。
- **重型工具面板延迟加载**：Git、上下文查看器、Computer 和本地文件编辑器首次打开时才加载；模型配置的专属样式随页面加载，降低工作台首屏读取量。
- **内置网页后台节流**：内置网页隐藏且闲置 30 秒后启用后台节流，保留页面和表单状态；Agent 操作、加载、下载、音视频和 DevTools 使用期间保持正常运行。
- **桌面发行物裁剪**：移除调试映射、工作区源码与非目标架构的 PTY 文件；原生终端和归档 Worker 保留。
- **全界面动效统一**：页面、标签、弹层与提示共用同一套节奏和方向——页面与标签按导航顺序横向切换，盖在上层的页面与编辑器升起、下沉；输入框的模型、模式、权限、指令菜单补齐入场；主题切换改为整窗一次溶解，不再逐块变色。开启「减少动效」或处于低配档位时不再为每个元素生成过渡，点击后的卡顿明显减少。
- **会话恢复与导入并入工具区**：会话历史的 OMP 恢复与 Claude / Codex 导入并入工具区，沿用原生选择器的搜索、键盘选择、会话预览和显式继续动线；恢复展示原生消息摘录与 Worktree 归属，导入支持原目录失效后的目标工作区选择，收起弹窗保留目录位置。
- **标注工作台三栏重做**：重做为来源、原文与意见并排的工作台，支持行号、高亮和双向定位；保留来源快照、审查准备与手动发送，关闭或切换来源后可恢复未完成标注。
- **子代理账号策略并入详情页**：使用提供商折叠列表与账号选择，和代理配置统一保存；列表显示规则摘要，切换代理或账户页保留账号草稿。
- **浏览器标签并入工作台标签行**：网页与 Git、Changes 等工具共用工作台标签行，可单独拖动、并排或浮出；地址、缩放、浏览空间与控制权集中在一行工具栏。
- **折叠卡片状态摘要**：折叠的 Git／Changes 卡片在标题右侧保留摘要——Git 报工作区文件状态计数与领先／落后，Changes 报最近一轮的文件数与行数增减；悬停可看完整拆分，展开后的正文与操作不变。
- **Environment 卡片快捷跳转**：变更行改为打开 Changes 面板；分支行仍打开 Git。
- **右侧栏与内容卡片精简**：简化边框与工具条；添加工具、组切换及隐藏侧栏集中在标签菜单中，卡片仍支持拖动、双击和键盘调整高度。
- **对话小地图左移**：对话小地图及配套浮层移到正文左侧，保持正文与 Composer 对齐；窄列仍使用原生滚动条。
- **Composer 项目上下文条按需显示**：仅在尚未发送消息的新对话中显示；已有对话通过顶栏查看项目和分支。
- **顶栏窗口标签栏模式**：主区没有对话时，顶栏显示对话和工具窗口标签，支持聚焦、关闭及新建；项目、分支、标题与 Fork/Handoff 操作随各自窗口显示。

### Fixed

- **Time Travel 路径别名排除**：修复 Windows 目录联接及 macOS 路径别名下可能把快照存储再次纳入快照的问题；工作区与存储目录统一使用真实路径进行排除。
- **Windows 关窗退出流程**：Windows 托盘不可用时关闭主窗口先走未保存文件确认与 Host 关停，不再被内置浏览器的隐藏窗口阻止退出；macOS 仍隐藏到 Dock，独立窗口继续保留。
- **旧版 Windows 10 终端组件**：安装包保留 WinPTY helper，修复 Windows 10 1809 / LTSC 2019 等系统上终端可能降级或 SSH 终端无法启动的问题。
- **特殊文件名与脚本换行符**：文件查看器保留 macOS/Linux 的合法反斜杠文件名；命令块执行将 Unix Shell 脚本的 CRLF 换行转为 LF，本地与 SSH 共用处理。
- **可选 Office 组件签名环境**：签名任务绑定现有 `release` 环境，沿用 Runtime 的签名密钥与审批流程。
- **Git 字面路径与监视器回收**：Git 单文件操作按字面路径执行，子目录工作区的 Git、Explorer 徽章和文件 Diff 使用一致路径，避免覆盖未选择的文件；工作区身份淘汰时释放文件监视器。
- **Bridge 丢事件恢复与中途操作并行**：Bridge 丢事件后继续结算在途请求并恢复快照；后台作业取消、子 Agent 终止和 BTW 中途操作不再等待主回合结束。
- **分页重同步与索引失效**：修复主、子对话分页重新同步后卡住，以及子 Agent 历史追加和 `@` 文件索引未失效的问题。
- **文档资源释放与 favicon 限流**：Renderer 重载、崩溃和关闭时释放旧文件资源并拒绝迟到的终端创建；favicon 超限时立即停止读取。
- **SSH 代理认证、公共出口校验与依赖更新**：SSH 网络代理要求连接认证，本机出口只连接已解析并检查的公共地址；修复可选 Web 传输的同源 GET 启动，并更新 Runtime ZIP 解码、Electron 和相关安全依赖。
- **后台任务卡片状态与离线空态**：可靠保留活动任务与已读服务日志，修复取消确认期间的任务替换、独立窗口摘要刷新和离线空态；打开已结束任务时自动展开并定位，隐藏任务不再因状态读取生成小组件。
- **子代理账号规则作用域**：账号规则只更新当前子代理的全局条目，避免将项目／会话生效配置写入全局；保留高优先级覆盖并显示其生效规则。
- **最小化最后对话窗口保留会话**：最小化最后一个可见对话窗口后保留该对话，仅在关闭最后一个对话视图时新建空对话。
- **中止后消息恢复与伴随附件**：中止后的待恢复消息保留主 Worker，直到显式恢复或删除；技能提示和附件随所属消息一起编辑、提升或删除。
- **服务等待停止与进程代次绑定**：服务等待就绪时可及时停止，启动等待始终绑定原进程代次。
- **超大会话读取与压缩来源保留**：大于 8 MiB 的会话仍可查看标题；长会话压缩阈值读取和 IDA 翻页减少重复扫描。实时对话消息与压缩记录保留完整 Runtime 来源信息。
- **卡片越界与横向滚动溢出**：修复 Changes 轮次标签过早省略、Agents 卡片拉高后行高异常和底边越界，以及用量热力图和首页 Token 日历造成整页横向滚动的问题。
- **统计页返回导航**：统计页返回按钮现在回到首页。
- **并排对话评测共享与导出减负**：并排对话共享后台评测任务与报告；准备失败和应用关闭时释放 Worker，导出结果不再逐页重读整份文件。
- **评测进度合并刷新**：评测进度事件合并刷新，避免慢查询叠出多条轮询链；隐藏窗口暂停读取，返回时立即刷新，后台任务继续运行。
- **浏览器空会话存档抑制**：浏览器临时加载状态不再反复写入标签存档，读取未使用浏览器的聊天不再积累空会话记录。
- **托管 Runtime 日常启动提速**：已验收的签名托管 Runtime 日常启动复用兼容性验收结果；文件、激活记录或验证契约变化时重新完整自检，保留每次文件内容检查和真实握手。大文件校验使用短生命周期 Worker，本地版本并行查找，减少启动等待。
- **空会话重连身份保留**：修复尚未发送消息的空会话在重连时因未保存而出现 “Session not found”；Bridge 就绪前保存会话身份，重连保留同一个会话。
- **SSH 重连上下文同步与 Web 连接释放**：SSH 重连时丢弃旧上下文结果，等待上下文期间失去同步的命令不会发送；Web 上下文关闭失败时仍释放本地连接。
- **Runtime 能力元数据**：补齐电脑控制能力，并使打包清单顺序与真实 Runtime 协议一致，修复签名前的能力哈希不匹配。
- **生产预览源码监听回收**：生产预览只保留一份递归源码监听，停止后释放监听器并停止调度重建。

## [0.1.17] - 2026-10-29

### Fixed

- 修复 macOS 随包 Runtime 在下载构建工件后丢失执行权限、首次启动无法激活的问题；打包暂存及本机安装恢复 `0755`，保留签名字节与包内 / ZIP 权限审计（[#18](https://github.com/the-snowpear/omp-studio/issues/18)）。激活失败时显示自检原因与隔离位置。
- 修复桌面升级后仍沿用旧 Runtime：启动时比较随包与当前版本，自动验签、自检并激活较新的随包版本；保留同版、更新的独立 Runtime 及回滚选择，继续按协议与能力协商兼容多版本（[#19](https://github.com/the-snowpear/omp-studio/issues/19)）。
- Worktree 创建选择支持关闭、Esc 和重新打开；等待操作时显示进度，失败后可重试，Runtime 断开后移除弹窗，避免故障弹窗挡住诊断入口（[#19](https://github.com/the-snowpear/omp-studio/issues/19)）。
- 修复 Runtime 在启动握手后断开仍被误报就绪的问题；保留启动失败状态并记录命令清单读取失败。

## [0.1.16] - 2026-10-29

### Fixed

- 修复应用更新在没有任何任务运行时仍提示「后台任务仍在运行」而拒绝重启（[#17](https://github.com/the-snowpear/omp-studio/issues/17)）。根因是会话创建时主 agent 即被登记为运行中，桌面端从未收到它的运行状态回落通知，更新检查却直接采信该状态；现在根 agent 的忙碌与否以会话是否仍在生成、是否有排队消息和未完成命令为准，失去会话的子代理残影不再阻塞。
- 更新被推迟时在提示中列出真正占用后台的代理或作业名，不再只给一句无法定位的通用文案。

### Changed

- 发布先为每个平台准备一次签名 Runtime，Windows/macOS 桌面包与 SSH 远程包共享同一份产物；main 在相关构建输入变化后预热六个平台的 Rust/Bun 缓存和 Windows 打包工具，供后续发布标签复用。预热已有 Runtime 时保留原始签名字节。
- 恢复 macOS Apple Silicon 发行包（0.1.15 未提供桌面包）：本版重新随 Release 提供 DMG、App ZIP 与 `updates-darwin-arm64` 更新目录，采用 ad hoc 签名、尚未公证。

## [0.1.15] - 2026-10-28

### Added

- 会话费用预算与会话树支出、只读上下文查看器、草稿专用听写及原生 `local://` 文件编辑；新增面板同时提供真实数据与隔离演示。
- 受限目录逐次审批设置、Ask 备注选项归属、WATCHDOG 审阅范围与推理开关、空闲回顾／压缩显式启用、自动压缩日志和同仓库 Worktree 恢复范围。
- 新会话支持不加载上下文指令文件；BTW 支持图片与 `side: true` 文件命令标题，模型发现支持服务端 reasoning 配置、决策模型与新增兼容字段。

### Changed

- Runtime 从 `18.12.6-studio.9` 升级到 `18.13.2-studio.10`，构建 Bun 升至 1.4.4；本版更新兼容基线为 0.1.15，旧版使用完整 Setup 升级。保留四组可重放接缝补丁。详见 [迁移记录](docs/migrations/omp-18.13.2.md)。

- 发布复用 npm、Electron、NSIS 和 WebView2 下载缓存，并在安装依赖后恢复匹配 Electron/架构的 node-pty 产物；普通 Studio 版本号升级不再导致依赖缓存失效。增加独立的 Windows x64/ARM64 缓存预热工作流，供发布前填充与验证。

### Fixed

- 模型页 OAuth 登录和模型刷新优先使用已安装的托管 Runtime，修复未在系统 PATH 安装 OMP 时提示 `omp executable was not found`（[#14](https://github.com/the-snowpear/omp-studio/issues/14)）。
- Runtime 启动探测显式固定临时工作区并隔离继承配置，避免自动切到共享临时目录后加载外部扩展；关联 [#3](https://github.com/the-snowpear/omp-studio/issues/3)，持续创建进程的完整故障保留用户复测。
- BTW 的文字与图片草稿在浮窗／停靠切换后保留；预算面板复用已协商能力，旧 Runtime 不发起未知命令。
- 更新弹窗适配窄窗口，精简下载与 GitHub 入口文案。

## [0.1.14] - 2026-10-28

### Fixed

- 修复 Windows 安装向导选定的目录在写入前被安装模式重置为 AppData 默认目录的问题；修复安装仍沿用已有目录（[#12](https://github.com/the-snowpear/omp-studio/issues/12)）。
- HTML 安装向导完成后自动进入收尾并退出隐藏的 NSIS 进程，避免修复安装后残留 Setup（[#12](https://github.com/the-snowpear/omp-studio/issues/12)、[#6](https://github.com/the-snowpear/omp-studio/issues/6)）。
- 修复 Windows 更新/修复时已有桌面快捷方式被默认移除、ARM64 安装包显示 x64、目录页图标溢出遮挡内容，以及完成页路径再次解析的问题。
- 图形向导不可用时使用完整原生向导，恢复目录选择、修复/降级确认与完成页；安装失败时显示未完成状态，避免隐藏进程或虚假完成。
- 修复 NSIS 与图形宿主交换中文路径时的编码差异，以及打包审计误选输出目录里旧版 Setup 的问题。

### Changed

- Windows 安装进度读取 NSIS 的实际数值和阶段；写入期间明确不可取消，移除未实现的回滚承诺。
- 发现应用运行时，提示从托盘「退出」后直接重试；只检查目标安装目录，不再强制结束任务。保留应用关窗隐藏到托盘的行为。
- 保留紫色四步向导，精简文案，改善明暗主题、长路径、键盘导航、弹窗焦点和发行说明入口；预览明确标记为演示。
- 图形宿主的 UI 与 WebView2 缓存按安装实例隔离到当前账户，移除共享目录的 Users 写权限。

## [0.1.13] - 2026-10-28

### Fixed

- 修复 Windows 和 macOS 启动时因 preload 引入 Host 的 Node 模块而显示「Studio client unavailable」的问题；保留沙箱与上下文隔离，并增加两平台的桥接挂载回归检查（[#8](https://github.com/the-snowpear/omp-studio/issues/8)、[#11](https://github.com/the-snowpear/omp-studio/issues/11)、[#6](https://github.com/the-snowpear/omp-studio/issues/6) 的启动报错）。

### Changed

- 六个平台的远程环境发布复用签名 Runtime；远程构建跳过 Renderer、Electron 二进制下载和重复桌面构建，发行工件上传减少额外压缩。
- 旧 Runtime 缓存可在核对源代码与公钥一致后迁移，沿用已发布签名字节，避免只改构建编排就重复编译同一 Runtime 版本。

## [0.1.12] - 2026-10-28

### Added

- 设置对话阅读宽度（标准、宽屏、铺满、自定义），并在窄窗口临时收缩/隐藏工作台面板；空间恢复时保留用户首选布局。窗口缩放时对话滚动锚定阅读位置（[#7](https://github.com/the-snowpear/omp-studio/issues/7)）。[宽度与窄窗说明](docs/conversation-width.md)。
- 中止或报错后的对话可在空输入框直接继续；正常结束的对话不触发额外模型调用。
- SSH 首次连接自动识别远端系统，经确认后安装私有 Node、Host 与签名 Runtime；发布 Linux、Windows、macOS 的 x64 / ARM64 远端环境包。
- SSH 使用本机模型配置与凭证服务，支持远端优先、仅远端、仅本机三种联网方式；工作台显示当前出口，并提供重试远端网络入口。

### Changed

- 自动检查更新和自动下载设置移至「设置 → 常规」，更新准备前再次读取开关，及时尊重用户暂停自动下载的选择。
- 开发检查统一为可按包运行的 `scripts/check.mjs`，加入包依赖与 Electron / Renderer 分层检查，并限制测试进程并发。

### Fixed

- 统计页在应用内正常显示：托管 Runtime 拉起 `omp stats` 时不再打开系统浏览器，且渲染进程的 CSP 不再注入到被内嵌的仪表盘（`frame-ancestors 'none'` 曾让整页白屏）。
- 开启 CLI 自动恢复时，Studio 新建会话仍创建独立会话，不再重复占用旧会话的写入租约（[the-snowpear/omp-studio#6](https://github.com/the-snowpear/omp-studio/issues/6)）。
- Runtime 更新检查提前显示桌面版本或协议不兼容的原因，禁用不可执行的更新入口；准备兼容桌面后仍可一起更新（[the-snowpear/omp-studio#6](https://github.com/the-snowpear/omp-studio/issues/6)）。
- 丢弃已被本机更高版本取代的旧 Runtime 更新事务，避免重新安装旧版本。
- Runtime 启动自检超时后清理进程树，并将启动阶段日志写入 Host 日志。
- 改善 SSH 主机名解析和目录冲突提示；空模型配置不再阻断凭证同步，Intel macOS 远端环境构建使用匹配的依赖安装检查。
- 修复窄窗口面板优先级残留、固定弹层定位、无实际宽度变化时未释放滚动锚定，以及终端自动调整尺寸抢焦点的问题。

## [0.1.11] - 2026-10-26

### Added

- OMP 18.12.6：新增「Ask and remember」审批模式、会话级批准与记住授权、忘记审批入口、后台作业树与详情、作业 widget、MCP 授权管理、历史会话只读咨询，以及新的原生设置。[迁移说明](docs/migrations/omp-18.12.6.md)。
- SSH 工作区开发预览：连接远端 Host 与 Runtime、浏览远端文件、使用远端终端，并支持凭据管理与连接恢复。[使用说明与限制](docs/ssh-workspaces.md)。
- 模型参数自动推荐：结合端点元数据和内置模型目录推荐容量与思考配置，显示参数来源，保留手工覆盖，并支持主动更新目录。[配置说明](docs/model-adaptation.md)。
- 设置 → 常规 → 字体：分别设置界面、终端和输出的字体及字号，支持搜索系统字体、自定义名称和独立恢复默认。[字体说明](docs/fonts.md)。
- 设置 → 背景：上传图片、动图或视频作为工作台 / 整个应用背景，支持预设、图库、不透明度、遮罩、模糊、填充与焦点。文件仅保存在本机，隐藏窗口时暂停视频，尊重系统「减少动态效果」。

### Changed

- Runtime 从 `18.10.4-studio.8` 升至 **`18.12.6-studio.1`**；本版应用与 Runtime 更新的最低兼容应用版本为 **0.1.11**，旧版请使用完整安装包升级。
- 统一下拉选择器与设置控件，改善明暗主题、背景透出、Computer Use 面板和各工作区布局；新对话欢迎内容垂直居中，简化快捷键提示。
- 统计页直接内嵌原生 OMP Stats 面板，按需启动托管 Runtime 的统计服务；移除旧统计 worker 与独立 Frustration 面板。
- 会话目录并发读取并缓存文件头，减少多个项目重复扫描的开销。
- 发布复用来源完全一致的签名 Runtime；默认发布 Windows x64 与 ARM64，macOS Apple Silicon 保留手动可选构建。

### Fixed

- 修复 Windows 启动时身份查询和权限设置后台命令造成的终端短暂闪现；补充 Runtime 首装自检的标准输出与错误输出日志，便于排查启动失败（关联 #3）。持续新增 Bun 进程的完整故障尚未复现，issue 保留跟进。
- 更新检查与下载统一使用 Electron 网络栈，支持镜像失败回退官方源、瞬时故障重试、超时与断点续传，避免失效缓存或过期 CDN 地址阻塞更新。
- 更新重启前识别运行任务、待处理交互、计划审阅、排队消息和后台代理，说明延期原因并保留已验证下载；修复同版本残留事务、恢复与关停失败后的会话恢复。
- 模型角色切换时按模型支持的档位映射思考配置，区分明确关闭与 Runtime 默认；修正模型获取、编辑及 YAML 预览的一致性。

## [0.1.10] - 2026-10-14

### Added

- OMP 18.10.4 的代理 OAuth 账号池、按模型压缩阈值与原生触发点预览、失败回退条件、额外指令文件、结构化任务结果、Git 工作区保护与本地语音速度设置。
- 历史工作区加入完整会话包迁移与匿名诊断导出；导入先检查内容和冲突，已有同 ID 会话保留并创建新分支。维护页提供 NTFS/APFS 透明压缩的候选预览、身份复查和结果。
- 会话 Worktree 管理、新会话目录选择及退出策略；Plan 评审支持原生执行档位与扩展响应，Ask 可折叠且保留未提交回答。
- 可选的下一消息预测，默认关闭，复用原生临时回合与用量记录；草稿状态和建议经过私有通道。评测页增加原生 Judge 模型选择。
- macOS Apple Silicon 增加仅验收 Runtime 的 CI 入口（`scope: macos-runtime`）；正式发布支持原生 arm64 构建、ad hoc 签名应用、DMG 与整包更新 ZIP。

### Changed

- Runtime 从 `18.8.0-studio.20` 升至 **`18.10.4-studio.8`**，沿用 overlay 与四组生成接缝。[逐版本变更、GUI 入口及验收记录](docs/migrations/omp-18.10.4.md)。应用与 Runtime 更新的最低兼容应用版本为 **0.1.10**；旧版使用完整安装包升级。
- 子代理使用代理配置中的模型和候选链，移除单次启动模型覆盖；移除已被上游取消的 Codex Code Mode 界面入口，旧写请求明确拒绝。
- 发布流水线在三个原生平台构建后运行打包版 Electron 验收；所有所选平台通过后才发布。发布页使用仓库内维护的文案，并核验下载链接对应真实附件。

### Fixed

- Worktree 的注册、当前目录和移除归属检查使用真实目录路径，兼容 macOS 临时目录别名及 Windows 短路径；解析失败时继续拒绝清理。
- 自动进入 Worktree 时同步切换工作台项目、文件树和分支显示，避免界面仍显示源工作区。

- 后台 Bash/Eval/Task 的后续输出继续更新原工具卡，取消状态与重连后的结果正确恢复；复用工具调用 ID 时按原生作业身份区分结果。
- 对齐原生 IPC、会话恢复和标题格式；日期生效的价格表不再误显示为非高峰折扣。Studio 服务控制遵循共享浏览器不可 detach 的原生限制。
- Runtime 的预测 smoke test 使用隔离的 Studio 配置；本地验证不自动学习外部历史。
- Ask 折叠快捷键按物理键码识别 macOS Option+H，并忽略输入法组合和按键长按；Mac 打包验收中的目录、归档选择与保存分别使用隔离路径。

### Validation

- Windows 本地全量检查（1,219 项 Node、787 项 Renderer）、824 项 Runtime 补丁测试、82 项工件元数据检查、30 项桌面端到端验收、旧版安装/回滚循环和 18 项流式性能门禁通过；最终桌面验收使用真实 Windows 8.3 短路径。
- 正式工件在 Windows x64、Windows ARM64、macOS arm64 runner 上分别重建与验收。macOS 应用采用 ad hoc 签名，未做 Apple 公证；自动化验收不代表人工 Gatekeeper、麦克风、系统输入法或付费模型服务的完整验证。凭据导入导出 GUI 仍暂缓。

## [0.1.9] - 2026-10-08

### Added

- 浏览器侧栏观察 OMP 使用的同一标签页，支持实例与标签选择、实时画面、导航和显式排他接管；Computer Use 增加目标、权限、截图与停止入口。
- 评测工作区加入 Ratchet：原生输入、评分器和计划审批，隔离工作区运行、轮次与费用边界、keep/revert 结果及停止控制。历史加入 Archive / Recap，诊断加入完整会话导出、GC 清理预览和连接诊断。
- 模型配置加入原生预设、有效速度档位、缓存保温状态和账户登出；子代理显示单次模型、思考档位、候选链及父子关系。支持会话标题图标、短码和生成策略。
- 产物库与对话支持 SVG、Mermaid、数值图表，以及 OBJ、PLY、WRL、X3DV、STL、glTF / GLB、USDA 图形预览；解析、纹理与关联文件通过本地受控通道并限制资源使用。

### Changed

- Runtime 固定迁移至 OMP **18.8.0**（`18.8.0-studio.20`，上游 `4ef97c8826ee012829a3e756b693a2a16a414f47`），合并 0.1.8 已发布能力；保留单 AgentSession、类型化 Bridge、原生设置注册器和生成式四组接缝补丁。[迁移说明与验收边界](docs/migrations/omp-18.8.0.md)。
- 媒体按“生成 / 语音 / 产物库”，Agent Hub 按“代理 / 后台任务 / 服务”，评测按“模型基准 / 判断批次 / Ratchet”组织。能力中心细分 Skills、Skillshare、插件、MCP、模板、资源与 IDA。
- 新界面复用 Studio 样式变量、页签、确认对话框、状态和错误提示，补齐明暗主题、密度、中英文以及预览与真实数据的共同展示路径。
- 预测输入使用原生轻量本地引擎；草稿经过私有有界通道，旧查询接口保持兼容并共用学习语料、下载与清理流程。外部历史只在明确导入后学习。
- 未显式配置时，Studio 的缓存保温默认关闭；既有显式值和独立 CLI 配置保持原样。新版完整 Setup 是应用与 Runtime 更新的兼容基线。

### Fixed

- 队列编辑、移除、纠偏和中止恢复保留图片与隐藏附件上下文，重连先查状态，不自动重发可能重复计费的请求；保留 0.1.8 草稿取回接口。
- 模型缺失时保留当前会话，展示缺失模型并等待用户选择替代模型，不静默换模型。
- 修复媒体页隐藏后仍持有播放和图形资源、服务表单与状态布局、标注提示和来源详情、录制主题、英文等待徽标压住标题，以及人工文件选择超过普通请求期限后界面失步。
- 修复显式停止 OMP 自行启动的 Edge 时，启动进程已退出导致浏览器未关闭的问题；连接用户已有浏览器时仍只断开观察连接。
- 新增 IDA 管理接口与旧版查看/编辑接口分开能力声明；数据库操作保留原生身份和版本校验，并在写入及保存关闭前生成可恢复副本。配置审批统一生命周期，切换会话或释放服务时撤销旧审批。

### Validation

- 发布以代码、迁移、补丁重放、元数据、签名工件和原生平台门禁为准。Windows 打包界面的全部图形格式、接管和资源释放人工矩阵尚未全部完成；预览截图及单元测试不等同于完整实机验收。
- macOS 本轮保留现有 CI 与代码兼容审查，不宣称完成新的实机 GUI 验证。真实 IDA 环境、付费模型/媒体/Live/Ratchet 请求、生产 Skillshare 写入及重置券消耗未纳入默认验证。

## [0.1.8] - 2026-10-01

### Added

- OMP 18.4.4 GUI：Runtime 消息组队列、可靠草稿取回、Ask 图片、子代理 BTW、模型服务档位与配置审批、命名空间技能、分页资源、输入预测、Stats/Frustration、Benchmark 阶段和 IDA 面板。[功能说明](docs/gui-18.4.4.md)。

- macOS（Apple Silicon，macOS 13+）桌面：
  - `npm run pack:mac` 产出 ad hoc 签名的 `.app`、首装 `.dmg` 和应用内更新用 zip。内置已签名的 `omp` Runtime，并由 `audit-mac` 审计，任一项不符即失败。
  - 窗口外观：左侧红绿灯；原生菜单栏，同时保留窗口内菜单；⌘ 快捷键与符号标签。
  - 生命周期：关窗留在 Dock，点 Dock 重开；按需阻止 App Nap；关机与注销不被拦截；不在“应用程序”文件夹时提示移动。
  - 本机工具：导入登录 shell 环境，探测 Command Line Tools，终端以 login shell 启动；支持访达、VS Code / Cursor 打开；麦克风授权（TCC）有引导。
- macOS 应用内更新对齐 v2：
  - 整包 zip 按 blockmap 差分下载，新版本在界面就绪后才提交；
  - 新版本启动失败时自动换回上一版本，同一文件不再推送；
  - Runtime 独立更新照常可用，激活前核对代码签名。
- 发布流水线可选（`include_macos`）构建 darwin-arm64 候选。资产包括：
  - `OMP-Studio-<ver>-macos-arm64.zip` / `.dmg`；
  - `OMP-Studio-Runtime-<rv>-macos-arm64.zip`；
  - `updates-darwin-arm64.json`。

  Windows 资产名不变。

### Changed

- Runtime 升至 `18.4.4-studio.38`：Host 丢失时 Runtime 自行退出（macOS 父进程看门狗），Live 音频改用短 socket 路径，会话 telemetry 采用 macOS 路径规则。
- 标题栏按 Window Controls Overlay 的实际区域让位：修正 Windows 上右侧的过度留白，以及标题栏提示气泡被误翻到下方。
- 产品文案不再写死“Windows”，文件管理器名称按平台显示（资源管理器 / 访达）。

### Fixed

- 图片消息取回失败可按原 ID 重试恢复，Composer 恢复后确认清除，不重复插入或发送。
- macOS 首次预测先创建私有锁目录；紧凑窗口下 Ask 翻页、附件与提交操作保持可见。
- 精简重复构建、测试与工件门禁，保留原生、协议、签名和更新验证。Windows/macOS 实包 GUI 各通过 19 项验收；macOS arm64 为未公证的 ad hoc 签名版本。[验收记录](docs/integration-18.4.4-macos.md)。

- 导航守卫改挂到 `webContents`：此前挂在 BrowserWindow 上，实际从未生效。外部 http(s) 链接改由系统浏览器打开。
- 权限请求只对可信渲染页放行；打包版只信任随包公钥，开发用的环境变量覆盖只在未打包时生效。
- 模型配置解析 agent 目录的方式与 Runtime 一致。

## [0.1.7] - 2026-09-25

### Added

- OMP v18.3.0 的 Studio 控制面：Agent Hub 服务与判断批次、账户/额度/重置券状态、通用标注、模型种类与角色回退链、离线 Token 计数和模型基准。
- 媒体工作台支持图片/视频生成、录音与导入转写、文本转语音和 Live 实时语音；增加按工作区/会话管理的产物库、私有流式预览与显式导入/导出。Live 沿用同一 AgentSession，隐藏窗口或断开时释放麦克风，不自动重连。
- 真实 PTY 的 Shell 录制与 `.studiocast` / `.ompcast` 回放；能力中心增加原生提示词模板、MCP 启动状态和 Skillshare 查询、安装、发布、维护、令牌管理。远程写入先展示具体确认单，新令牌仅展示一次并手动复制。

### Changed

- Runtime 固定升级至 OMP v18.3.0（`18.3.0-studio.12`），同步模型种类、原生角色、按角色排列的回退链及旧版 web/judge 配置迁移。浏览器侧栏暂缓。[版本差异与适配范围](docs/migrations/omp-18.3.0.md)。
- Claude 重置券保留首次使用前询问，并通过 Studio 审批界面接收确认；默认不自动消耗。服务默认会话归属，保存不自动启动；删除会话默认保留媒体产物，级联删除须明确选择。
- 流式工具回放改为有界增量存储；后台对话按可见目标降低中间更新频率，恢复窗口立即补齐，审批与终态保持即时。
- 生产构建将代码高亮移到有界 Worker，保留即时显示的代码框；Mermaid 增加大小预算、串行队列、取消和缓存上限。开发模式保留旧高亮路径。
- 增加 Main/Host、Renderer、Runtime 本地数值性能日志和可重复基准；会话关闭后释放 Engine 发布快照及计数登记。维护与回滚见 [性能文档](docs/performance.md)。
- 会话切换时，运行工具卡在不可见的稳定阶段完成初始展开，避免正文淡入后继续移位；正常工具交接与手动展开动画保留。

### Fixed

- 对齐 OMP 新版 find/wait/process/agent 工具展示，非文件写入不再误入文件变更列表。
- 异步视频任务恢复时继续查询原任务，避免重复提交；会话切换、窗口隐藏或连接关闭时释放 Live 麦克风资源。
- 桌面 Runtime 冷启动与 Bridge 连接统一使用 30 秒期限，避免初始化尚未完成就提前超时。

### Validation

- 完成源码、补丁重放、Windows 原生 Runtime、隔离安装/回滚、Electron 媒体/PTY、本地安装包及流式性能验证。真实云端付费媒体、Live、判断/基准请求、Skillshare 生产写入与 Claude 重置券消耗尚未实测；具体范围见[验收报告](docs/migrations/omp-18.3.0.md#external-acceptance-decisions)。

## [0.1.6] - 2026-09-20

### Added

- 应用内增量更新：桌面与 Runtime 共用 Ed25519 签名清单、防回退序号、HTTP Range 差分下载与持久化事务，后台准备后手动「重启更新」；Runtime 可独立更新并保留 Stable／Canary 通道；设置 → 高级提供上一桌面版本的准备与重启恢复；旧全机安装经一次性迁移安装转入当前用户目录。[设计与验收边界](docs/updates.md)。
- 接入 BTW 持久话题与追问、`^模型` 委派标签、Claude／Codex 会话导入，以及任务 effort／服务档位、视觉问答、TypeSafe 和默认关闭的推测读取设置；新增界面同时支持真实与预览模式。
- 展示 Advisor 独立费用、实际服务模型和生成速率，补齐结构化任务结果与 Parallel／Ollama Cloud 搜索配置。
- 模型配置页的 `models.yml` / `config.yml` 结构化预览改为随图形化表单实时变化：供应商名称、Base URL、API 类型、鉴权方式、自定义模型、模型 Override 与高级项改动都会立刻反映在卡片里，角色换主模型或 Thinking 也立刻更新 `modelRoles.<id>`，不再需要保存后重进。表单有未保存改动时卡片显示为只读并由表单驱动，未接管的字段（含未来新增键与注释）仍原样保留，保存路径与 host 写入语义一致。

### Changed

- Runtime 升级至 `18.2.5-studio.6`，迁移 pi-tui 拆包接缝、异步凭据及会话接口；`/delete` 保留 `/drop` 别名。[更新和验收报告](docs/migrations/omp-18.2.5.md)。
- 本版是首个以 v2 增量更新目录发布的桌面版本：0.1.5 及更早的安装经签名迁移索引引导运行一次完整 Setup（旧全机安装同时迁移到当前用户目录），此后进入应用内增量更新流程。

### Fixed

- 流式输出的工具链里，自动展开的尾部工具卡改为动画展开，不再直接跳变出现；模型连续产出多个工具、链条从一张卡增长到多张卡时，前一张卡在原地动画收起、新卡动画进场，不再因子树重挂载瞬间消失。运行中的卡片收起时仍同步卸载正文，不为看不见的过渡白渲染。
- 主会话流式运行时 `/btw` 直接打开旁路历史；模型标签在回退、分支与消息恢复后保持可编辑。
- 会话流式期间点「新建会话」（同项目「＋」、顶栏新建或归档后新建）后发送的提示词不再被记入上一个会话的本地排队消息：`session.create` 回执落地前，输入框与排队条目的会话归属按新会话判定，提示词改为等待新会话创建后发出；该窗口内的草稿、侧栏当前行标记与临时标题也不再归到旧会话。

## [0.1.5] - 2026-09-13

### Added

- 支持按 Shell 退出码控制的 while/until 循环、类型化 Prewalk 重启及基于对话内容的自动命名。
- 增加 Plan 自动保存、配额重置等待与实验笔记式上下文设置（均默认关闭；实验上下文需重启 Runtime 生效，状态区明确区分配置值、生效值与待重启状态）。
- 模型配置页接入 Muse Code / Command Code，支持只读分时价格、长上下文定价区间与扩展上下文窗口展示。

### Changed

- OMP Runtime 固定迁移至 v18.1.18（`18.1.18-studio.5`），全面同步 overlay、接缝补丁与运行时身份校验。
- Windows 打包支持 `OMP_PACK_OUTPUT_DIR` 独立目录输出，保障发布工件审计隔离。

### Fixed

- 隔离 Agent 停靠后禁止复活与隐式发送唤醒，并正确展示嵌套仓库补丁。
- 优化重试等待期限及断流恢复重连状态；修复循环条件在暂停、取消、切换会话及 Vibe 激活竞态下的迟到提交问题。
- 模型能力适配真实图片发送策略，修复零价格被丢弃及固定价格覆盖继承动态费率的缺陷。

## [0.1.4] - 2026-09-06

### Added

- 签名更新资源发布：应用负载、完整 Setup、Runtime 四件套与更新索引统一通过 Ed25519 验签和 SHA-256 校验。
- Runtime canary 独立发现签名预发布资源，与稳定版分别记录更新序号；应用仍跟随稳定版。
- 建立正式发行签名身份，配置 GitHub release 环境，并记录密钥保管、发布与恢复流程。

### Changed

- Runtime 更新至 18.1.10 系列，并同步 Studio Bridge 扩展。
- tag 发布自动重建 Runtime；手动发布支持经过验证的应用负载和 Runtime 最低 Main 版本配置。
- 本版要求完整 Setup 升级，建立新的更新和恢复基线；已试用旧签名索引的安装请手动运行 Setup。

### Fixed

- 修复应用负载下载完成后取消或退出导致同版本无法重试的问题。
- 下载前检查客户端契约和 Studio 协议兼容性，不兼容时转为完整安装包。
- Runtime 候选版本激活后若无法恢复会话，自动尝试恢复上一版本与原会话。
- 修复更新取消测试在异步文件操作结束前清理目录造成的竞态。
- 修复 Windows 短路径或目录别名导致工作区内拖入文件被误判为外部文件的问题。
- 修复显式指定 Runtime 工件目录后仍混入其他扫描目录、导致安装版本选错的问题。

## [0.1.3] - 2026-09-04

### Added

- **系统托盘驻留与后台运行**：支持在关闭窗口时隐藏至系统托盘，维持 Host 与流式任务后台持续运行；提供托盘右键快捷菜单（打开/安全退出）、流式退出二次确认拦截与多实例唤起支持。
- **Explorer 文件「更多操作」菜单**：工作区文件树文件与目录行新增快捷操作菜单（⋯ 及右键），支持外部编辑器（VS Code / Cursor / Windsurf）打开、系统资源管理器定位、路径复制与「添加上下文」。
- **侧栏与文件树展开状态持久化**：侧栏项目折叠状态与 Explorer 目录展开层级自动持久化至本地存储，应用重启或刷新后自动恢复上次展开状态。
- **端到端流式渲染性能门禁**：新增 `npm run perf:streaming`（`scripts/streaming-perf-gate.mjs`），引入自动化 Chromium 环境与 CDP 性能指标监控，保障长会话生成时的渲染帧率与布局稳定性。
- **侧栏会话行快捷操作菜单**：侧栏每条会话行支持更多操作菜单（⋯ 及右键），提供重命名、Fork、Handoff、Compact、导出与归档等能力。

### Changed

- **流式对话渲染链路重构与性能优化**：
  - 时间线改用虚拟滚动（`@tanstack/react-virtual`）与行高跨挂载记忆缓存，显著提升长会话浏览与流式更新性能。
  - 引入增量式 Markdown 流式解析（`markdownBlocks`），支持块级语义切分与 Mermaid 图表渲染缓存。
  - 长输出文本采用分块懒布局（`content-visibility: auto`），抑制长输出期间的样式重算与布局开销。
- **网络搜索配置中心重做**：
  - 重构模型设置中的网络搜索面板，提供可视化搜索链拖拽排序、就绪状态实时预览与 23 款主流搜索引擎品牌图标接入。
  - 支持应用内直接录入与持久化 API 密钥，无缝衔接底层运行时凭证库；支持上游 OAuth 认证与环境变量说明。
  - 补齐 SearXNG、Exa 等搜索引擎的高级检索参数与配置项。
- **UI 动效与交互平滑化**：
  - 工具卡与批量链展开/折叠过渡动画在流式生成期间保持平滑。
  - 优化会话切换过渡效果，引入渐变淡出与骨架屏（Skeleton），消除切换会话时的版式突变与空白跳跃。
  - 全局统一「加入上下文」文案与中英文本地化翻译为「添加上下文」（Add Context）。
  - Agent Hub 列表展示统一按创建时间升序排列，避免流式更新时的列表位置频繁重排。
- **资源开销与生命周期调优**：
  - 空闲 Runtime Worker 驻留回收 TTL 从 10 分钟调整为 5 分钟，降低多会话驻留时的常驻内存占用。
  - 优化小地图（Minimap）流式同步与滚轮事件，合并 rAF 写入批处理，消除高频布局抖动。

### Fixed

- **流式视口跟随与滚动抖动**：修复新消息发送瞬间与长输出时的列表跳动问题，统一跟底写入逻辑，避免用户手动上滚浏览后被强制拽回底部。
- **界面高频重渲染与自持循环**：消除应用内图标在更新时的重复 innerHTML 解析，修复 Composer 尺寸折叠监听导致的无效 rAF 循环。
- **恢复任务进度胶囊 (Task Progress Dock)**：恢复输入框上方的实时 Todo 任务追踪与当前轮次文件改动（Diff）预览面板。
- **「回到最新」悬浮按钮体验**：悬浮按钮固定定位至输入框右上角，支持用户手动脱离底部后快速跳转并自动显隐。
- **子代理停靠与用量统计**：修复子代理在 Park 停靠后用量统计显示归零与计时器异常爬升的问题，正确保留最终用量与耗时。
- **跨会话切换历史显示**：修复切换会话或组件重新挂载时 Transcript 偶发闪空的问题。
- **轮次中止时工具结果丢失**：修复在轮次被用户手动中止时已完成工具调用结果丢失的问题。

## [0.1.1] - 2026-08-16

### Added

- **供应商模型自动获取能力**：模型配置 · 供应商新增 / 编辑页「模型」区块新增「自动获取模型」按钮。支持直接读取该供应商的模型列表接口（OpenAI 兼容 `/models`、Anthropic `/v1/models`、Google Generative AI、Ollama `/api/tags` 等），解析提取上下文窗口（Context Window）、输出上限（Max Output）及思考/视觉能力，生成可勾选清单一键导入 Custom Models。

### Fixed

- **运行时动态新增模型切换报错**：修复在供应商页新增模型后返回工作台切换报错 `runtime rejected the request arguments` 的问题。在模型切换未命中时主动触发 `modelRegistry.refresh("offline")` 热重载本地配置，与 OMP 内置 `/model` 保持一致，无需重启即可无缝热生效。
- **全新环境 Runtime 初始化与冷启动**：修复在电脑原先未安装 OMP 且无 `~/.omp` 目录的纯净环境下 Runtime 解析失败与初始化异常问题，完善自动初始化与环境骨架补齐逻辑。
- **思考强度格式校验与序列化**：修复在新建供应商与添加模型时，思考强度（Thinking Budget）格式解析与离散/数值模式映射问题，确保配置正确保存与加载。
- **Host 账本与错误回执展示**：优化失败回执文案，优先保留 Runtime 真实的拒绝原因（如 `Model is not available: provider/id`），避免统一被压缩为固定的无意义报错。

## [0.1.0] - 2026-08-15

- 初始正式版本发布，提供 OMP Studio 桌面工作台、Session 管理、审批模式与工具链集成。

[Unreleased]: https://github.com/the-snowpear/omp-studio/compare/v0.2.21...HEAD
[0.2.21]: https://github.com/the-snowpear/omp-studio/compare/v0.2.20...v0.2.21
[0.2.20]: https://github.com/the-snowpear/omp-studio/compare/v0.2.19...v0.2.20
[0.2.19]: https://github.com/the-snowpear/omp-studio/compare/v0.2.18...v0.2.19
[0.2.18]: https://github.com/the-snowpear/omp-studio/compare/v0.2.17...v0.2.18
[0.2.17]: https://github.com/the-snowpear/omp-studio/compare/v0.2.16...v0.2.17
[0.2.16]: https://github.com/the-snowpear/omp-studio/compare/v0.2.15...v0.2.16
[0.2.15]: https://github.com/the-snowpear/omp-studio/compare/v0.2.14...v0.2.15
[0.2.10]: https://github.com/the-snowpear/omp-studio/compare/v0.2.9...v0.2.10
[0.2.9]: https://github.com/the-snowpear/omp-studio/compare/v0.2.8...v0.2.9
[0.2.8]: https://github.com/the-snowpear/omp-studio/compare/v0.2.7...v0.2.8
[0.2.7]: https://github.com/the-snowpear/omp-studio/compare/v0.2.6...v0.2.7
[0.2.6]: https://github.com/the-snowpear/omp-studio/compare/v0.2.5...v0.2.6
[0.2.5]: https://github.com/the-snowpear/omp-studio/compare/v0.2.4...v0.2.5
[0.2.4]: https://github.com/the-snowpear/omp-studio/compare/v0.2.3...v0.2.4
[0.2.3]: https://github.com/the-snowpear/omp-studio/compare/v0.2.2...v0.2.3
[0.2.0]: https://github.com/the-snowpear/omp-studio/compare/v0.1.17...v0.2.0
[0.1.17]: https://github.com/the-snowpear/omp-studio/compare/v0.1.16...v0.1.17
[0.1.16]: https://github.com/the-snowpear/omp-studio/compare/v0.1.15...v0.1.16
[0.1.15]: https://github.com/the-snowpear/omp-studio/compare/v0.1.14...v0.1.15
[0.1.14]: https://github.com/the-snowpear/omp-studio/compare/v0.1.13...v0.1.14
[0.1.13]: https://github.com/the-snowpear/omp-studio/compare/v0.1.12...v0.1.13
[0.1.12]: https://github.com/the-snowpear/omp-studio/compare/v0.1.11...v0.1.12
[0.1.11]: https://github.com/the-snowpear/omp-studio/compare/v0.1.10...v0.1.11
[0.1.10]: https://github.com/the-snowpear/omp-studio/compare/v0.1.9...v0.1.10
[0.1.9]: https://github.com/the-snowpear/omp-studio/compare/v0.1.8...v0.1.9
[0.1.8]: https://github.com/the-snowpear/omp-studio/compare/v0.1.7...v0.1.8
[0.1.7]: https://github.com/the-snowpear/omp-studio/compare/v0.1.6...v0.1.7
[0.1.6]: https://github.com/the-snowpear/omp-studio/compare/v0.1.5...v0.1.6
[0.1.5]: https://github.com/the-snowpear/omp-studio/compare/v0.1.4...v0.1.5
[0.1.4]: https://github.com/the-snowpear/omp-studio/compare/v0.1.3...v0.1.4
[0.1.3]: https://github.com/the-snowpear/omp-studio/compare/v0.1.1...v0.1.3
[0.1.1]: https://github.com/the-snowpear/omp-studio/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/the-snowpear/omp-studio/releases/tag/v0.1.0
