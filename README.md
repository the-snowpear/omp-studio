<a id="top"></a>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/readme/hero-dark.svg">
    <img src="docs/readme/hero-light.svg" width="100%" alt="OMP Studio — Desktop GUI &amp; Arrangeable Workbench for oh-my-pi (omp) AI Coding Agent｜把 Agent 装进一张随你摆放的工作台">
  </picture>
</p>

<h1 align="center">OMP Studio</h1>

<p align="center">
  <b>AI coding workbench for <a href="https://github.com/can1357/oh-my-pi">oh-my-pi</a> (<code>omp</code>) AI coding agent</b><br>
  Windows · macOS · Linux 桌面工作台 — 多窗口对话、子 Agent、Git、终端、浏览器、电脑操作、MCP 与 SSH
</p>

<p align="center">
  <a href="https://github.com/the-snowpear/omp-studio/releases"><img src="https://img.shields.io/github/v/release/the-snowpear/omp-studio?include_prereleases&style=flat-square&label=release&color=7c4dff" alt="Release"></a>
  <a href="https://github.com/the-snowpear/omp-studio/releases"><img src="https://img.shields.io/github/downloads/the-snowpear/omp-studio/total?style=flat-square&color=d946ef" alt="Downloads"></a>
  <a href="https://github.com/the-snowpear/omp-studio/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/the-snowpear/omp-studio/ci.yml?style=flat-square&label=CI" alt="CI"></a>
  <a href="#下载安装"><img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-0ea5e9?style=flat-square" alt="Windows | macOS | Linux"></a>
  <a href="package.json"><img src="https://img.shields.io/badge/node-24_LTS-339933?style=flat-square" alt="推荐 Node.js 24 LTS"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-64748b?style=flat-square" alt="MIT"></a>
  <a href="https://linux.do/"><img src="https://img.shields.io/badge/LINUX%20DO-社区-FFB003?style=flat-square" alt="LINUX DO"></a>
</p>

<p align="center">
  <b><a href="https://the-snowpear.github.io/omp-studio/">官方网站</a></b>
  &nbsp;·&nbsp; <a href="#窗口化工作台">窗口化工作台</a>
  &nbsp;·&nbsp; <a href="#能力全景">能力全景</a>
  &nbsp;·&nbsp; <a href="#下载安装">下载安装</a>
  &nbsp;·&nbsp; <a href="#独立-web-工作台">Web 工作台</a>
  &nbsp;·&nbsp; <a href="#从源码运行">从源码运行</a>
  &nbsp;·&nbsp; <a href="#架构">架构</a>
  &nbsp;·&nbsp; <a href="docs/README.md">文档</a>
  &nbsp;·&nbsp; <b><a href="README.en.md">English</a></b>
</p>

<br>

**OMP Studio** 是 [oh-my-pi](https://github.com/can1357/oh-my-pi)（`omp`）的开源 **AI 编程工作台**，支持 Windows、macOS 与 Linux。从准备任务、并行运行 Agent，到查看工具结果和审查代码改动，对话、Git、终端与浏览器都在同一工作台中。支持本地、SSH、WSL 2 项目，也可通过独立 Web 工作台使用。

**按任务摆放你的工作空间。** 对话和工具可以拖成浮窗、吸附分屏、停靠到任意一侧，或变成独立系统窗口。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/readme/workbench-dark.webp">
    <img src="docs/readme/workbench-light.webp" width="100%" alt="新版编程对话：工具执行过程、定时提示、输入框与项目工具">
  </picture>
</p>

> [!NOTE]
> **0.2.23** 上游 OMP 升级至 **19.8.14**（Runtime `19.8.14-studio.11`，6,772 条模型）：新增 Agent Hub 多选控制与待办进度、神经元剂量 `/dose`、模型指令 Markdown、会话级模型角色、文本工具权限与默认值变更审查、本机 Live 桌面通话、本地交接仅保存与指定重置券兑换；同时新增侧栏后台完成未读标记（#136）与子 Agent 顶部实时思考档位（#140）。 [本版发布说明](docs/releases/v0.2.23.md)
>
> 截图使用本版本实际组件与隔离演示数据；账户、模型名和用量为示例。使用时配置自己的模型账户，应用不内置供应商密钥。

## 从任务到代码审查

- **准备输入**：新建对话先进入草稿。按类别查找引用、继续补全目录，将长文本折叠或展开编辑；附件导入显示进度并支持取消。检测到的秘密使用绑定会话的锁芯片。
- **选择工作方式**：选择模型与思考强度，按会话调整采样参数或固定 OAuth 账户；在主输入框选择可用的本地子 Agent，可直接向它发消息。
- **跟进并行任务**：多场对话并排，在 Agent Hub 查看子 Agent，处理计划与审批，或安排后续定时提示。定时提示需要所属会话保持运行。
- **审查执行结果**：阅读 Markdown 思考与工具输出，查看模型用过的图片，按回合检查文件变化。Git / Worktree、GitHub 与 GitLab 阅读都在工作台内；GitLab 需要已登录的 `glab`。

<a id="窗口化工作台"></a>

## 窗口化工作台

- 从侧栏或顶栏拖出对话，草稿和工具随窗口保留。
- 贴边、贴角吸附，或选用六种布局模板；拖动共用分界线调整相邻区域。
- 工具可在左侧栏、对话工具区、右侧栏、底栏和浮窗之间移动。
- 窗口可固定在工作区或应用内，也可成为独立系统窗口，放到另一块显示器；重启后恢复布局。

[停靠、布局与快捷键指南](docs/workbench-docking.md)

<a id="能力全景"></a>

## 能力全景

<table>
<tr>
<td width="50%" valign="top">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/home-dark.webp">
  <img src="docs/readme/home-light.webp" width="100%" alt="首页：最近项目与 Token 用量曲线、热力图">
</picture>
<h3>首页与用量</h3>
最近项目一键回到工作台；Token 折线图和热力图可按年、月、周、日切换。对话顶栏可随时展开本轮用量、缓存命中和上下文占用。
</td>
<td width="50%" valign="top">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/history-dark.webp">
  <img src="docs/readme/history-light.webp" width="100%" alt="会话历史与 Time Travel">
</picture>
<h3>会话历史 · Time Travel</h3>
按回合保存工作区快照，预览文件变化后，可以只恢复代码、只恢复对话或两者都恢复，恢复前会留下备份。此功能默认关闭。详见 <a href="docs/time-travel.md">Time Travel</a>。
</td>
</tr>
<tr>
<td width="50%" valign="top">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/agent-hub-dark.webp">
  <img src="docs/readme/agent-hub-light.webp" width="100%" alt="Agent Hub 展示代理状态、请求、Token 用量与任务详情">
</picture>
<h3>Agent Hub</h3>
集中查看主对话和全部子 Agent 的状态、请求数、Token 用量和花费；支持 worker 子 Agent、任务文件和按子代理设置账号策略。
</td>
<td width="50%" valign="top">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/model-config-dark.webp">
  <img src="docs/readme/model-config-light.webp" width="100%" alt="新版模型配置：供应商账户与用途筛选">
</picture>
<h3>统一模型配置</h3>
按用途筛选模型，管理供应商、账户与请求兼容项；按角色指定模型和思考强度，按会话调整采样或固定 OAuth 账户。目录更新保留手动配置。
</td>
</tr>
<tr>
<td width="50%" valign="top">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/capabilities-dark.webp">
  <img src="docs/readme/capabilities-light.webp" width="100%" alt="能力中心：Skills / Plugins / MCP / Slash Commands">
</picture>
<h3>能力中心</h3>
集中管理 Skills、Plugins、MCP 与命令；在当前进程动态挂载、卸载或重启 MCP，回应信息请求，查看已学习技能的来源，并可按需忘记。
</td>
<td width="50%" valign="top">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/settings-dark.webp">
  <img src="docs/readme/settings-light.webp" width="100%" alt="新版设置页：分组导航与搜索">
</picture>
<h3>设置与更新</h3>
按分组搜索设置，查看生效值的来源；保存模型配置时保留 YAML 注释和既有凭据。诊断中心提供进程与内存报告，切换中英文保留编辑状态。详见 <a href="docs/settings.md">设置说明</a>。
</td>
</tr>
</table>

<details>
<summary><b>还有这些</b>：浏览器、电脑操作、Git、文件查看、SSH、评测、语音……</summary>

| 能力 | 说明 | 文档 |
|---|---|---|
| **聊天浏览器** | 原生网页、多标签、人工与 Agent 控制交接、DevTools、元素截图引用、持久登录空间，并接入原生 WebMCP | [browser.md](docs/browser.md) |
| **电脑操作** | 动作与截图联动、历史画面、按会话停止和显式继续、只读界面结构 | [computer-use.md](docs/computer-use.md) |
| **Git / Changes** | 暂存、diff、提交、Fetch / Pull / Push、提交图和 Worktree；Changes 按回合列出文件变化 | [feature-index.md](doc/feature-index.md) |
| **文件查看器** | 文本编辑、Markdown、PDF、图片、音视频、Excel / CSV；Word / PPT 通过可选组件打开 | [file-viewer.md](docs/file-viewer.md) |
| **SSH 工作区** | 连接远程项目并按需部署签名运行环境，在远端运行 Agent、编辑文件、使用 Git 和终端。短时断线时会尝试重新附加原 Host | [ssh-workspaces.md](docs/ssh-workspaces.md) |
| **WSL 2 工作区** | 从 Windows 桌面版选择 Linux 发行版和目录，在其中运行 Agent、Git 和终端 | [wsl-workspaces.md](docs/wsl-workspaces.md) |
| **手机访问** | 在同一局域网内配对手机，继续所选本地项目中的已有会话 | [mobile-access.md](docs/mobile-access.md) |
| **Web 工作台** | 独立 Host、局域网 HTTPS、设备接管、文件和 Git 读写、共享终端 | [web-ui.md](docs/web-ui.md) |
| **BTW 旁路追问** | 不打断主线程地追问；支持图片、分支和子代理复用 | [btw.md](docs/btw.md) |
| **语音输入** | 点击或按住空格听写，内容插入到光标位置；失败后可从内存恢复录音 | [dictation.md](docs/dictation.md) |
| **评测工作区** | 原生基准、指令遵循评测、后台执行、历史对比，以及 Ratchet 最佳版本差异导出 | [evaluation.md](docs/evaluation.md) |
| **画布与媒体** | 辅助整理项目素材：编排文本、图片、视频和音频，连接生成或转写节点，并支持图片裁剪与标注；需要配置对应媒体模型 | [canvas.md](docs/canvas.md) |
| **对话细节** | 工具卡片、Plan / Vibe / 审批、排队与中途回复、Shell 回放、提示缓存状态和最多四条输入预测 | [omp-18.18.0.md](docs/migrations/omp-18.18.0.md) |

</details>

<br>

<a id="下载安装"></a>

## 下载安装

| 平台 | 安装包 | 说明 |
|---|---|---|
| **Windows x64** | `OMP-Studio-Setup-<版本>-windows-x64.exe` | 安装器，支持应用内更新 |
| **Windows ARM64** | `OMP-Studio-Setup-<版本>-windows-arm64.exe` | 骁龙等 ARM 设备 |
| **macOS Apple Silicon** | `OMP-Studio-<版本>-macos-arm64.dmg` | macOS 13+；ad hoc 签名，尚未公证 |
| **Linux x64** | `OMP-Studio-<版本>-linux-x64.deb` / `.AppImage` | Ubuntu 24.04 / glibc 2.39+；[安装与沙箱说明](docs/linux.md) |

前往 **[官方网站下载页](https://the-snowpear.github.io/omp-studio/#download)** 或 **[GitHub Releases](https://github.com/the-snowpear/omp-studio/releases)** 下载。具体文件名以 Release 页为准。Runtime 与更新目录使用 Ed25519 签名；Windows 安装包没有 Authenticode 签名。

<details>
<summary><b>macOS 首次打开被拦截？</b></summary>

打开 dmg，把 OMP Studio 拖进「应用程序」。当前预览版是 ad hoc 签名，尚未公证，首次打开会被 Gatekeeper 拦截。处理方法任选其一：

- 打开「系统设置 › 隐私与安全性」，点「仍要打开」；
- 或在终端执行：

```bash
xattr -dr com.apple.quarantine "/Applications/OMP Studio.app"
```

也可以按 [getting-started.md](docs/getting-started.md) 从源码运行，或用 `npm run pack:mac` 自行打包。

</details>

> [!TIP]
> 模型与登录沿用 OMP 的 `models.yml` / `omp login`。**本仓库不内置任何供应商密钥。**

<br>

<a id="独立-web-工作台"></a>

## 独立 Web 工作台

<details>
<summary><b>展开教程：独立启动、浏览器配对与局域网访问</b></summary>

无需启动桌面程序，就能在浏览器里使用工作台。Web 与桌面共用 Host 所在系统账户的项目、会话、模型配置和终端；关闭浏览器页面或退出桌面程序后，Host 继续运行。

### 1 · 下载并启动

从 **[GitHub Releases](https://github.com/the-snowpear/omp-studio/releases/latest)** 下载匹配系统与架构的 `omp-studio-remote-<版本>-<平台>` 运行环境包并解压。Windows、macOS、Linux 均提供 x64 / ARM64 包，内含 Node、Runtime、Web 页面与终端模块。

在解压目录打开终端，执行对应命令。

**Windows（PowerShell）：**

```powershell
.\omp-studio-web.cmd start
.\omp-studio-web.cmd pair
```

**macOS / Linux：**

```bash
./omp-studio-web start
./omp-studio-web pair
```

默认本机地址为 `http://127.0.0.1:8560`。打开 `pair` 输出的链接，确认授权范围并点击配对；链接有效期为 **60 秒**，过期后重新运行 `pair`。后续命令以 macOS / Linux 为例，Windows 将 `./omp-studio-web` 换成 `.\omp-studio-web.cmd`。

### 2 · 打开项目并开始使用

配对后点击 **接管**，即可发送消息、处理审批、编辑文件、执行 Git 操作和使用终端。点击 **打开本地文件夹** 时，填写的是 **Host 机器上的绝对目录路径**。模型与账号在工作台的模型配置中设置。

已配对浏览器可在刷新和 Host 重启后继续连接。切换设备时，再次点击 **接管**；原设备保留草稿，已有任务继续执行。关闭网页不会结束 Shell，关闭终端或停止 Host 才会结束它。

### 3 · 从局域网其他设备访问

将示例 IP 换成 Host 机器实际的局域网地址：

```bash
./omp-studio-web listen --ip 192.168.1.20
./omp-studio-web certificate OMP-Studio-CA.cer
./omp-studio-web pair
```

通过可信方式把导出的 CA 证书传到自己的电脑、平板或手机，安装并信任后，再打开 `pair` 输出的 **HTTPS 链接**。使用桌面程序时，也可以从右下角的 **Web 访问** 完成地址选择、证书导出与配对，并核对证书 SHA-256 指纹。

用 `./omp-studio-web devices` 查看设备，`./omp-studio-web revoke <device-id>` 撤销授权。运行不带 `--ip` 的 `./omp-studio-web listen` 可关闭局域网访问。本功能面向本机或局域网内同一系统账户的工作台共享。

### 4 · 查看状态、停止与升级

```bash
./omp-studio-web status
./omp-studio-web stop
```

停止前先结束正在运行的任务和终端；明确需要强制终止时使用 `stop --force`。升级时停止旧 Host，再替换运行环境包并重新启动，项目与会话数据仍保留在 Studio 配置目录中。

源码启动、设备授权、日志与功能范围详见 **[Web 工作台完整教程](docs/web-ui.md#中文)**。

</details>

<br>

<a id="从源码运行"></a>

## 从源码运行

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/readme/quickstart-dark.svg">
    <img src="docs/readme/quickstart-light.svg" width="88%" alt="终端动画：clone、npm install、overlay apply、npm run preview">
  </picture>
</p>

源码构建推荐 **Node.js 24 LTS（24.15.0 及以上）**，另需 Git 和 [Bun](https://bun.sh)。也支持 22.22.2 及以上的 22.x 和 Node.js 26 及以上版本。

```bash
git clone --recurse-submodules https://github.com/the-snowpear/omp-studio.git
cd omp-studio
npm install
npm run omp:overlay:apply
npm run preview
```

Windows 从仓库根目录运行上面的 `npm run preview` 即可启动；macOS 需要先安装 Xcode Command Line Tools。

Linux 支持源码运行与 `npm run pack:linux` 原生打包；环境、安装、更新与沙箱说明见 [Linux 客户端](docs/linux.md)。正式桌面附件为 AppImage / deb；Release 中的 Linux remote 压缩包用于 SSH Host 与独立 Web 工作台。

<details>
<summary><b>接上真实的托管 Runtime</b>（首次较慢）</summary>

```bash
npm run omp:install-deps     # MSVC Build Tools + Rust（macOS：检查 Xcode CLT / rustup / Bun）
npm run omp:overlay:apply    # 把 overlay 铺进 vendor 并套用接缝补丁（幂等）
npm run omp:keys             # 每台机器一次，生成本地签名密钥
npm run omp:build:host       # 构建 omp --mode studio-host
npm run preview
```

完整步骤与故障排查见 [docs/getting-started.md](docs/getting-started.md)。

</details>

<details>
<summary><b>开发者常用命令</b></summary>

| 命令 | 用途 |
|---|---|
| `npm run check` | 架构约束、选择器规则、编译、核心包和渲染层测试 |
| `npm run check -- --fast` | 只跑架构约束、选择器规则和编译 |
| `npm run check -- --only renderer` | 只编译渲染层依赖，再跑核心渲染测试 |
| `npm run check -- --production` | 追加 Vite 生产包和远端 Host 产物检查（CI 使用） |
| `启动预览.cmd` / `启动预览版.cmd` | 开发预览，分别使用真实 Host 数据和演示数据 |
| `npm run omp:patches:regen` | 改完 vendor 后回收 overlay 并重写接缝补丁 |

开发循环、预览模式和补丁 regen 见 [docs/development.md](docs/development.md)；改功能前先查 [doc/feature-index.md](doc/feature-index.md)。

</details>

<br>

<a id="架构"></a>

## 架构

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/readme/architecture-dark.svg">
    <img src="docs/readme/architecture-light.svg" width="100%" alt="架构：Renderer → StudioClient → Desktop IPC → Host facade → 本机服务 / Studio Bridge → OMP Runtime">
  </picture>
</p>

**不变量**（详见 [docs/architecture.md](docs/architecture.md)）：

- 类型与文档冲突时，以 `packages/studio-protocol` 和 `client-contract` 为准。
- Renderer 拿不到 Bridge token、进程句柄或 OMP 会话路径，只看到不透明 id。
- 未知 mutation 一律失败关闭；`accepted` 不代表成功。
- Runtime 断开后封存旧 epoch，未完成的请求标记为 `outcome_unknown`。

<details>
<summary><b>仓库结构</b></summary>

```text
apps/desktop          Electron 主进程；平台差异集中在 src/platform/
apps/renderer         Vite + React 工作台
packages/             协议、Host、客户端、传输、平台、测试工具
omp-patch/overlay     Studio 自有的 Runtime 源码（上游不存在的路径）
omp-patch/patches     对上游文件的接缝补丁，按子系统分四组（不要手改）
omp-patch/vendor      oh-my-pi 子模块（只提交 gitlink）
packaging/            Windows NSIS、macOS 与 Linux 安装包资源
docs/                 使用与开发文档
```

</details>

<details>
<summary><b>Runtime 是怎么维护的？</b></summary>

Runtime 钉在 oh-my-pi 子模块上，Studio 的改动分两层：

- **overlay**：Studio 自有文件，上游没有这些路径，按普通源码编辑，升级上游时不会冲突；
- **接缝补丁**：只包含对上游已有文件的改动，按上游子系统分成四组，统一用 `npm run omp:patches:regen` 生成。

托管 Runtime 以 `omp --mode studio-host` 启动，产物使用 Ed25519 校验。详见 [omp-patch/README.md](omp-patch/README.md)。

</details>

<br>

## 常见问题

<details>
<summary><b>它和 omp CLI 是什么关系？</b></summary>

OMP Studio 是 omp 的桌面外壳。模型、登录、Skills 和会话都沿用 OMP 自己的配置与格式；Studio 通过 Bridge 调用 Runtime 的语义能力，不包装终端。上游 OMP 的缺陷请提交到 [can1357/oh-my-pi](https://github.com/can1357/oh-my-pi)。

</details>

<details>
<summary><b>支持哪些模型？需要我提供密钥吗？</b></summary>

支持 OMP 能连接的全部供应商，例如 Anthropic、OpenAI、OpenRouter、本地 LM Studio 等。密钥和登录走 OMP 的 `models.yml` / `omp login`，本仓库不内置任何密钥。

</details>

<details>
<summary><b>截图里的数据是真的吗？</b></summary>

不是。README 中的截图和动画都在预览模式下录制，使用的是演示数据；实际使用时，界面只显示 Host 和本机返回的真实数据。

</details>

<details>
<summary><b>出问题了去哪看日志？</b></summary>

Host 诊断日志在 `%APPDATA%\omp-studio\logs\host-YYYY-MM-DD.log`，macOS 在 `~/Library/Application Support/omp-studio/logs/`。应用内的「诊断中心」也可以查看。反馈问题请提交 [Issue](https://github.com/the-snowpear/omp-studio/issues)。

</details>

<br>

## 文档

| 入门 | 功能 | 开发 |
|---|---|---|
| [从源码运行](docs/getting-started.md) | [工作台停靠与布局](docs/workbench-docking.md) | [开发循环](docs/development.md) |
| [设置说明](docs/settings.md) | [Time Travel](docs/time-travel.md) | [架构与不变量](docs/architecture.md) |
| [应用内更新](docs/updates.md) | [聊天浏览器](docs/browser.md) · [电脑操作](docs/computer-use.md) | [功能 → 文件索引](doc/feature-index.md) |
| [更新日志](CHANGELOG.md) | [SSH 工作区](docs/ssh-workspaces.md) · [文件查看器](docs/file-viewer.md) | [overlay / 接缝补丁](omp-patch/README.md) |
| [全部文档](docs/README.md) | [BTW](docs/btw.md) · [语音输入](docs/dictation.md) · [评测](docs/evaluation.md) | [发布流程](docs/releasing.md) |

## 参与贡献

欢迎提交 Issue 与 PR。开始前请先阅读 [CONTRIBUTING.md](CONTRIBUTING.md) 和 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)。**安全问题请不要发到公开 Issue**，按 [SECURITY.md](SECURITY.md) 私下报告。

中文交流、建议与反馈欢迎来 [LINUX DO](https://linux.do/) 社区，感谢佬友们的支持。

## 许可证

[MIT](LICENSE)。第三方声明见 [NOTICE](NOTICE)。钉住的 Runtime 来自 [oh-my-pi](https://github.com/can1357/oh-my-pi)（MIT；Pi by Mario Zechner，omp by Can Bölük）。Studio 的 overlay 和接缝补丁是本仓库的独立工作，同样以 MIT 授权。

<p align="center">
  <a href="#top">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/readme/footer-dark.svg">
      <img src="docs/readme/footer-light.svg" width="100%" alt="Give your agents room to work. · 回到顶部">
    </picture>
  </a>
</p>
