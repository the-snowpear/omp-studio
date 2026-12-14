# OMP Studio 0.2.17

**2026-12-13** · OMP 19.5.0 · Runtime `19.5.0-studio.13` · [简体中文](https://github.com/the-snowpear/omp-studio/blob/main/docs/releases/v0.2.17.md#简体中文) · [English](https://github.com/the-snowpear/omp-studio/blob/main/docs/releases/v0.2.17.md#english) · [v0.2.16 → v0.2.17](https://github.com/the-snowpear/omp-studio/compare/v0.2.16...v0.2.17)

**先聊方案，再动手。** 在纯对话里讨论想法，选好本地项目后让 Agent 接着做。想试另一条路时，分叉会话，在分支地图里并排比较结果。桌面端也可以直接打开 SSH 和 WSL 项目。

**Start in Chat and pick up the work in a project.** Discuss an idea without tools, then continue with an Agent in a local repository. Fork the conversation to try another approach and compare the results side by side. You can also open SSH and WSL projects directly from the desktop.

## 下载 / Downloads

| 平台 / Platform | 安装包 / Installer |
|---|---|
| Windows x64 | [Setup](https://github.com/the-snowpear/omp-studio/releases/download/v0.2.17/OMP-Studio-Setup-0.2.17-windows-x64.exe) |
| Windows ARM64 | [Setup](https://github.com/the-snowpear/omp-studio/releases/download/v0.2.17/OMP-Studio-Setup-0.2.17-windows-arm64.exe) |
| macOS Apple Silicon | [DMG](https://github.com/the-snowpear/omp-studio/releases/download/v0.2.17/OMP-Studio-0.2.17-macos-arm64.dmg) · [ZIP](https://github.com/the-snowpear/omp-studio/releases/download/v0.2.17/OMP-Studio-0.2.17-macos-arm64.zip) |
| Linux x64 | [deb](https://github.com/the-snowpear/omp-studio/releases/download/v0.2.17/OMP-Studio-0.2.17-linux-x64.deb) · [AppImage](https://github.com/the-snowpear/omp-studio/releases/download/v0.2.17/OMP-Studio-0.2.17-linux-x64.AppImage) |

已有用户可在「设置 → 更新与维护」检查更新。macOS 首次安装建议下载 DMG，安装包采用 ad hoc 签名，尚未公证。Linux x64 需要 AVX2 和 glibc 2.39 或更高版本。

Check for updates in **Settings → Updates and maintenance**. For a first install on macOS, use the DMG. The macOS packages are ad hoc signed and unnotarized. Linux x64 requires AVX2 and glibc 2.39 or later.

<details>
<summary><strong>独立 Web / SSH 运行环境下载 · Standalone Web and SSH downloads</strong></summary>

| 平台 / Platform | x64 | ARM64 |
|---|---|---|
| Windows | [zip](https://github.com/the-snowpear/omp-studio/releases/download/v0.2.17/omp-studio-remote-0.2.17-win32-x64.zip) | [zip](https://github.com/the-snowpear/omp-studio/releases/download/v0.2.17/omp-studio-remote-0.2.17-win32-arm64.zip) |
| macOS | [tar.gz](https://github.com/the-snowpear/omp-studio/releases/download/v0.2.17/omp-studio-remote-0.2.17-darwin-x64.tar.gz) | [tar.gz](https://github.com/the-snowpear/omp-studio/releases/download/v0.2.17/omp-studio-remote-0.2.17-darwin-arm64.tar.gz) |
| Linux | [tar.gz](https://github.com/the-snowpear/omp-studio/releases/download/v0.2.17/omp-studio-remote-0.2.17-linux-x64.tar.gz) | [tar.gz](https://github.com/the-snowpear/omp-studio/releases/download/v0.2.17/omp-studio-remote-0.2.17-linux-arm64.tar.gz) |

通过桌面端连接 SSH 时，Studio 会提示你准备远端环境。要单独运行 Web 工作台，请按运行服务的机器选择压缩包，解压后使用下表中的命令。[SSH 工作区](https://github.com/the-snowpear/omp-studio/blob/v0.2.17/docs/ssh-workspaces.md) · [Web 工作台](https://github.com/the-snowpear/omp-studio/blob/v0.2.17/docs/web-ui.md)

The desktop app prompts you to set up the remote environment over SSH. To run the Web workbench separately, download the archive for the machine hosting it, extract it and run the commands below.

| 系统 / OS | 启动 / Start | 获取配对链接 / Get a pairing link |
|---|---|---|
| Windows | `omp-studio-web.cmd start` | `omp-studio-web.cmd pair` |
| macOS / Linux | `./omp-studio-web start` | `./omp-studio-web pair` |

</details>

## 简体中文

### 先聊想法，再决定在哪个项目里动手

**纯对话**适合写作、问答和讨论方案。点侧栏「纯对话」旁的 **＋**，不用先选项目。可以附上本地文件、图片，或从另一段会话里只选几条消息作为背景。纯对话不会向模型提供工具，模型无法自行读取项目文件或执行终端命令。[#94](https://github.com/the-snowpear/omp-studio/issues/94)

- **开始前选好系统提示词。** 可以使用默认极简提示词、自定义内容，或留空。会话开始后提示词锁定，想换一种写法时可以复制它另开一段对话。
- **准备写代码时，选「在项目中继续…」。** 例如，先在纯对话里敲定登录流程，再选择本地仓库，让新的 Agent 会话接着实现。原讨论留在「纯对话」里，可以随时回去尝试另一个方案。纯对话目前仅限本机。

### 对比两种方案，找到当时做决定的那一步

侧栏会把分叉会话挂在来源路径下。单击历史路径预览提问和时间，双击切换。整支可以折叠，也可以右键把一条分叉移出或移回。这些整理操作只改变侧栏布局。

![分支地图示例。左侧选中分叉点，右侧对比任意行识别斜杠命令和仅支持第一行两种方案。](https://raw.githubusercontent.com/the-snowpear/omp-studio/23256abc2398508ba5076cde80b64daa50f406cb/docs/images/releases/v0.2.17-branch-zh.png)

*图中使用演示数据。左边选分叉点，右边并排查看两条路径各自的提问、工具调用和回复。*

- **比较。** 用 `Alt+B` 打开分支地图，选择分叉点。对比同一项目中的会话时，遇到另一条会话独有的消息，可以直接打开所属会话。通过父会话 ID 关联的 CLI 分叉也能显示。
- **切换与回退。** 切换路径不会改写磁盘文件。需要回退时，可以选整轮，也可以保留到某个回复或工具步骤，预览后再决定要恢复哪些文件。文件恢复只覆盖 Runtime 记录的改动，Shell 命令产生的其他副作用需要另行处理。
- **移动与归档。** 用 `/move` 或 `/cd` 将会话移到另一项目，当前窗口和未发送的草稿会一起跟过去。浏览项目 B 的历史时，项目 A 的最近列表保持独立。归档在后台进行，完成后可以从通知撤销。

### 从桌面直接进入 SSH、WSL 和 Git 工作树

点「项目与对话」旁的 **＋**，在「项目位置」选择 **SSH 远程**。选择已保存的主机即可浏览远端文件夹。首次连接时，点「新建 SSH 连接」，填写主机信息后选「连接并选择目录」。Windows 上也可以选 **WSL**，从发行版里挑选文件夹。[#57](https://github.com/the-snowpear/omp-studio/issues/57)

![创建项目窗口，展示本机、SSH 远程和 WSL 三个入口，以及三台示例主机。](https://raw.githubusercontent.com/the-snowpear/omp-studio/23256abc2398508ba5076cde80b64daa50f406cb/docs/images/releases/v0.2.17-remote-zh.png)

*这里列出的是演示主机。打开项目后，侧栏会标出主机名和系统，Git、终端和 Runtime 在远端运行。如果连接失败，Studio 会提示错误，不会改到本机打开同名目录。*

如果希望在新任务开始时选择是否使用独立的 Git 工作树，可以把 `worktree.onStart` 设为 `ask`。**首条消息会等你选好工作区再发送**。选择「创建并进入」后，消息只在新工作树的会话里发送一次。默认值仍为 `off`。[#67](https://github.com/the-snowpear/omp-studio/issues/67)

### 输入框里的命令、排队消息和后台任务

| 想做的事 | 在 0.2.17 中怎么做 |
|---|---|
| 直接从计划开始 | 新建项目对话后就能输入 `/plan`、`/vibe`、`/goal`，也能从「＋」选模式。无需先发一条普通消息。可用命令取决于 Runtime。[#104](https://github.com/the-snowpear/omp-studio/issues/104) |
| 把正在看的文件附给 Agent | 从同一工作区的文件窗口标题、标签或图片预览拖到输入框，稍停再放下。引用插入后，原窗口保持打开。 |
| 临时跑一条命令 | 在空闲的 Agent 会话里输入 `! echo hello` 或 `$ print(1+2)`，核对目录和内容后确认执行 Bash 或 Python。用 `!!` 或 `$$` 可让输出只显示在界面里，不加入模型上下文。 |
| 单独追问一个问题 | 用 `/tan` 开一个分身，停泊后仍能从卡片追问。追问交给该分身处理，不会另起一轮主对话。 |
| 查看排队和运行中的工作 | 输入框托盘集中显示排队消息、定时任务和草稿。后台 Bash 作业会更新最近一行输出，点击可查看对应进程。作业回收后，完整输出可能过期。 |

**如果发送途中断线并出现 `OUTCOME_UNKNOWN`，先核对原会话记录。** 可以从输入框托盘的「恢复」找回未确认的图文消息，单独恢复或追加到当前草稿。Studio 不会自动重发，以免重复执行。[#100](https://github.com/the-snowpear/omp-studio/issues/100)

### 工作台、模型与诊断

- **窗口和侧栏。** 统一了导航栏、文件树和 Agent Hub 的图标，调整了字体、输入框和折叠动效。拖动工具窗能预览吸附位置，按住 Ctrl（macOS 上为 ⌘） 可暂停吸附。Wayland 仍可使用独立窗口，无法置顶时菜单会说明原因。
- **后台活动。** 运行角标只统计运行中的代理，Shell 作业仍能在活动中心查看。忽略某次服务失败后，重启也不会重复提醒。历史和日志仍可查看，下一次失败会单独提示。[#106](https://github.com/the-snowpear/omp-studio/issues/106)
- **模型配置。** 选择器优先显示当前连接、工作区和语言下可复用的配置，再刷新列表。模型配置页可以按价格和智能分比较模型，供应商卡片会提示已知的停服日期。折叠的供应商按需加载模型行。
- **请求排查。** 模型迟迟没有返回或正在重试时，可以从对话查看等待状态和重试信息，进入请求调试，按代理查看请求与流记录。统计服务不可用时，页面会给出重试入口。

模型配置页在开发阶段做过一组同机对照。以下是从点击导航到目标供应商卡片可见的耗时中位数。

| Windows x64 · 模型配置页 | 优化前 | 优化后 |
|---|---:|---:|
| 首次打开 | 722 ms | **337 ms** |
| 返回工作台后再次打开 | 566 ms | **284 ms** |

测试使用开发阶段基于 OMP 19.4.3 的 Electron 生产构建，配置 5 个模拟供应商、每家 100 个模型，每组测 3 轮。数据只说明这次页面改造的效果，未用两个正式安装包做对照。[测试条件和原始记录](https://github.com/the-snowpear/omp-studio/blob/v0.2.17/doc/secondary-pages-perf-results.md)

### 升级后值得检查的两项设置

- **下一条消息建议默认关闭。** 手动开启后，模型可能在回复结束时额外发起一次预测请求，产生用量。已有明确设置保持不变，本地词语补全不受影响。
- **自动检查和自动下载默认开启，可以分别关闭。** 在「设置 → 更新与维护 → 软件更新」调整。下载完成后点击「重启更新」才会安装。运行中的任务、待审批操作或排队消息会推迟重启。处理完再点一次即可，普通退出不会安装。[更新说明](https://github.com/the-snowpear/omp-studio/blob/v0.2.17/docs/updates.md)

**仍在跟踪。** 迟到的工具结果现在会写回对应的历史卡片，实时列表会释放副本。长时间运行时的内存增长仍在排查 [#99](https://github.com/the-snowpear/omp-studio/issues/99)。Windows 上因 `icacls` 授权失败导致的自动重连问题也尚未复现 [#100](https://github.com/the-snowpear/omp-studio/issues/100)。

---

## English

### Start with a conversation and bring it into a project later

Choose **＋** next to **Chat** in the sidebar to brainstorm, write or ask a question without opening a project. Attach local files, images or just a few messages from an earlier conversation. Chat gives the model no tools to read project files or run commands on its own. [#94](https://github.com/the-snowpear/omp-studio/issues/94)

- **Choose a system prompt before you start.** Use the minimal default, write your own or leave it empty. The prompt locks when the session starts. You can copy it into another chat to try a variation.
- **Choose “Continue in a project…” when you’re ready to build.** For example, work out a sign-in flow in Chat, then pick a local repository. A new Agent session picks up the discussion there. The original chat stays available if you want to explore a different approach. Chat is currently local only.

### Compare approaches and find the decision that changed the outcome

The sidebar groups forks under the path they came from. Click a path to preview the prompt and time, or double-click to switch. Collapse a whole group or right-click a fork to move it out and back. Organizing the sidebar leaves the conversation history intact.

![The branch map compares two ways to recognize slash commands, on any line or only on the first.](https://raw.githubusercontent.com/the-snowpear/omp-studio/23256abc2398508ba5076cde80b64daa50f406cb/docs/images/releases/v0.2.17-branch-en.png)

*Example data. Select a fork on the left to compare the prompts, tool calls and replies on each path side by side.*

- **Compare.** Press `Alt+B` to open the branch map and select a fork. When comparing sessions in the same project, you can open the session that owns a message unique to its path. The map also recognizes CLI forks linked by parent session ID.
- **Switch or rewind.** Switching paths leaves files on disk alone. To rewind, choose a whole turn or keep the conversation through a particular reply or tool step. Preview the changes and choose which files to restore. Recovery covers changes recorded by the Runtime. Other effects of shell commands may need manual cleanup.
- **Move or archive.** Use `/move` or `/cd` to move a session to another project and keep your window and unsent draft. Browsing another project’s history leaves your current project’s recent list intact. Archiving runs in the background, with an undo action in the completion notification.

### Open SSH and WSL projects from the desktop

Choose **＋** next to **Projects & Chats**, then **SSH Remote** under **Project location**. Select a saved host to browse its folders. For a new host, choose **Add SSH connection**, enter the connection details and select **Connect & browse**. On Windows, choose **WSL** to browse a distribution’s folders. [#57](https://github.com/the-snowpear/omp-studio/issues/57)

![Create Project offers This computer, SSH Remote and WSL. The SSH list shows three example hosts.](https://raw.githubusercontent.com/the-snowpear/omp-studio/23256abc2398508ba5076cde80b64daa50f406cb/docs/images/releases/v0.2.17-remote-en.png)

*Example hosts. Once you open a project, the sidebar identifies its host and operating system. Git, the terminal and the Runtime run on the remote host. A failed connection shows an error and never opens a matching local folder.*

To choose whether to use a separate Git worktree for a new task, set `worktree.onStart` to `ask`. **The first message waits for your choice.** Selecting “Create and open” sends it once in the new worktree’s session. The default remains `off`. [#67](https://github.com/the-snowpear/omp-studio/issues/67)

### Commands, queues and background work

| What you want to do | How to do it in 0.2.17 |
|---|---|
| Start in a particular mode | Enter `/plan`, `/vibe` or `/goal` in a new project conversation, or pick a mode from **＋**. You can do this before sending a regular message. Available commands depend on the Runtime. [#104](https://github.com/the-snowpear/omp-studio/issues/104) |
| Attach a file you’re viewing | Drag its window title, tab or image preview into the composer in the same workspace. Pause briefly and drop. The original window stays open. |
| Run a quick command | In an idle Agent session, type `! echo hello` for Bash or `$ print(1+2)` for Python. Review the directory and command before confirming. Use `!!` or `$$` to display the output without adding it to the model’s context. |
| Explore a side question | Start a tangent with `/tan`. After parking it, ask a follow-up from its card. The tangent handles the question without starting another main conversation turn. |
| Check pending work | The composer tray brings together queued messages, scheduled tasks and drafts. Background Bash jobs show the latest line of output. Click through to the corresponding process. Full output may expire when the job is reclaimed. |

**If a disconnect leaves a message marked `OUTCOME_UNKNOWN`, check the conversation before sending it again.** Open **Recovery** in the composer tray to restore the unconfirmed text and images or append them to your draft. Studio won’t resend them automatically. [#100](https://github.com/the-snowpear/omp-studio/issues/100)

### Workbench, models and diagnostics

- **Windows and sidebar.** Navigation, the file tree and Agent Hub share a new set of icons. Typography, inputs and sidebar transitions have also changed. Drag a tool window to preview its drop position. Hold Ctrl (⌘ on macOS) to pause snapping. On Wayland, independent windows remain available and the menu explains when always-on-top is unavailable.
- **Activity.** The running count includes agents only. Shell jobs remain in the Activity Center. Dismiss a specific failed service run to hide its alert across restarts. Its history and logs remain available, and a new failure can still alert you. [#106](https://github.com/the-snowpear/omp-studio/issues/106)
- **Models.** The picker can show a cached configuration for the same connection, workspace and language while refreshing the list. Compare models by price and intelligence score, and check provider cards for known shutdown dates. Model rows load when you expand a provider.
- **Diagnostics.** When a request stalls or retries, open its details from the conversation to see wait and retry information. Request debugging separates requests and stream records by agent. The statistics page now offers a retry if its service is unavailable.

We measured how long it took for the target provider card to appear after navigating to model configuration on the same machine during development.

| Windows x64 · Model configuration | Before | After |
|---|---:|---:|
| First visit | 722 ms | **337 ms** |
| Return from the workbench | 566 ms | **284 ms** |

These are medians of three runs per configuration using production Electron builds from the OMP 19.4.3 stage of development, with five simulated providers and 100 models each. The measurements cover this page optimization only. We did not benchmark the two released installers against each other. [Method and measurements](https://github.com/the-snowpear/omp-studio/blob/v0.2.17/doc/secondary-pages-perf-results.md)

### Two settings worth checking after upgrading

- **Next-message suggestions are off by default.** Enabling them can add a billable prediction request after a reply. Explicit preferences and local word completion are unchanged.
- **Automatic checks and downloads are both on by default.** Control them separately in **Settings → Updates and maintenance → Software Updates**. Click **Restart to update** to install. Running tasks, pending approvals or queued messages delay the restart. Try again once they clear. Quitting normally leaves the update unapplied. [Update guide](https://github.com/the-snowpear/omp-studio/blob/v0.2.17/docs/updates.md)

**Still under investigation.** Late tool results now appear on the corresponding history card, and the live list releases its copy. We’re still tracking memory growth in long-running sessions in [#99](https://github.com/the-snowpear/omp-studio/issues/99). We haven’t reproduced the Windows reconnect failure following an `icacls` permission error reported in [#100](https://github.com/the-snowpear/omp-studio/issues/100).

---

[完整变更 / Full diff](https://github.com/the-snowpear/omp-studio/compare/v0.2.16...v0.2.17) · [发布前验证范围 / Verification scope](https://github.com/the-snowpear/omp-studio/blob/v0.2.17/docs/reviews/v0.2.17-release-review.md) · [反馈问题 / Report an issue](https://github.com/the-snowpear/omp-studio/issues/new/choose)
