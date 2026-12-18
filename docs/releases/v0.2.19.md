# OMP Studio 0.2.19

**2026-12-18** · OMP 19.5.0 · Runtime `19.5.0-studio.39` · [简体中文](https://github.com/the-snowpear/omp-studio/blob/v0.2.19/docs/releases/v0.2.19.md#简体中文) · [English](https://github.com/the-snowpear/omp-studio/blob/v0.2.19/docs/releases/v0.2.19.md#english)

**项目在 SSH 或 WSL，模型跑在本机？** 现在可以按连接和供应商授权。长工具输出可以原地展开，收起的计划也可以从标题卡继续评审。

**Working over SSH or WSL with a model running locally?** Grant access per connection and provider. Expand long tool output inline and resume a pending plan review from its title card.

## 下载 / Downloads

| 平台 / Platform | 安装包 / Installer |
|---|---|
| Windows x64 | [Setup](https://github.com/the-snowpear/omp-studio/releases/download/v0.2.19/OMP-Studio-Setup-0.2.19-windows-x64.exe) |
| Windows ARM64 | [Setup](https://github.com/the-snowpear/omp-studio/releases/download/v0.2.19/OMP-Studio-Setup-0.2.19-windows-arm64.exe) |
| macOS Apple Silicon | [DMG](https://github.com/the-snowpear/omp-studio/releases/download/v0.2.19/OMP-Studio-0.2.19-macos-arm64.dmg) · [ZIP](https://github.com/the-snowpear/omp-studio/releases/download/v0.2.19/OMP-Studio-0.2.19-macos-arm64.zip) |
| Linux x64 | [deb](https://github.com/the-snowpear/omp-studio/releases/download/v0.2.19/OMP-Studio-0.2.19-linux-x64.deb) · [AppImage](https://github.com/the-snowpear/omp-studio/releases/download/v0.2.19/OMP-Studio-0.2.19-linux-x64.AppImage) |

已有用户可在「设置 → 更新与维护」检查更新。macOS 首次安装建议下载 DMG，安装包采用 ad hoc 签名，尚未公证。Linux x64 需要 AVX2 和 glibc 2.39 或更高版本。

Check for updates in **Settings → Updates and maintenance**. For a first install on macOS, use the DMG. The macOS packages are ad hoc signed and unnotarized. Linux x64 requires AVX2 and glibc 2.39 or later.

<details>
<summary><strong>独立 Web / SSH 运行环境下载 · Standalone Web and SSH downloads</strong></summary>

| 平台 / Platform | x64 | ARM64 |
|---|---|---|
| Windows | [zip](https://github.com/the-snowpear/omp-studio/releases/download/v0.2.19/omp-studio-remote-0.2.19-win32-x64.zip) | [zip](https://github.com/the-snowpear/omp-studio/releases/download/v0.2.19/omp-studio-remote-0.2.19-win32-arm64.zip) |
| macOS | [tar.gz](https://github.com/the-snowpear/omp-studio/releases/download/v0.2.19/omp-studio-remote-0.2.19-darwin-x64.tar.gz) | [tar.gz](https://github.com/the-snowpear/omp-studio/releases/download/v0.2.19/omp-studio-remote-0.2.19-darwin-arm64.tar.gz) |
| Linux | [tar.gz](https://github.com/the-snowpear/omp-studio/releases/download/v0.2.19/omp-studio-remote-0.2.19-linux-x64.tar.gz) | [tar.gz](https://github.com/the-snowpear/omp-studio/releases/download/v0.2.19/omp-studio-remote-0.2.19-linux-arm64.tar.gz) |

通过桌面端连接 SSH 时，Studio 会提示你准备远端环境。要单独运行 Web 工作台，请按运行服务的机器选择压缩包，解压后使用下表中的命令。[SSH 工作区](https://github.com/the-snowpear/omp-studio/blob/v0.2.19/docs/ssh-workspaces.md) · [Web 工作台](https://github.com/the-snowpear/omp-studio/blob/v0.2.19/docs/web-ui.md)

The desktop app prompts you to set up the remote environment over SSH. To run the Web workbench separately, download the archive for the machine hosting it, extract it and run the commands below.

| 系统 / OS | 启动 / Start | 获取配对链接 / Get a pairing link |
|---|---|---|
| Windows | `omp-studio-web.cmd start` | `omp-studio-web.cmd pair` |
| macOS / Linux | `./omp-studio-web start` | `./omp-studio-web pair` |

</details>

## 简体中文

### 在 SSH / WSL 会话里用这台电脑上的模型

假设模型服务运行在 Windows 的 `127.0.0.1:3425`，项目在 WSL 中。更新执行端环境后，在 **工作位置 → 本机模型网关** 为该供应商选择 **使用本机网关**。Studio 通过现有连接转发请求，Windows 端添加凭据。SSH 连接也可以单独设置。

- **新增或变化的回环供应商默认停用。** 可先跳过，继续使用文件、终端和其他模型。公网出口设置独立生效。
- **只授权可信目标。** 使用本机网关时，该供应商的密钥留在本机。两端都会处理输入和输出，目标可使用你的额度。选择 **使用远端同地址** 时，执行端直接访问该地址，密钥可能保存在执行端。升级前已同步的密钥可能仍有副本，请按需清理和轮换。
- 网关支持 OpenAI Responses 和 Chat Completions 的模型目录和 HTTP 流式推理。原生 Ollama、Anthropic Messages 与 WebSocket 暂不支持。详见 [SSH](https://github.com/the-snowpear/omp-studio/blob/v0.2.19/docs/ssh-workspaces.md#本机模型网关) 和 [WSL](https://github.com/the-snowpear/omp-studio/blob/v0.2.19/docs/wsl-workspaces.md#本机模型网关) 设置。

### 找回对话、查看工具输出和继续评审

- 侧栏按项目显示对话与分支。长列表只渲染可见区域附近的条目。启动时可查看本地环境的安装、校验和恢复进度，进入工作台后可从标题栏继续查看。
- 写入、编辑、求值和 Bash 工具生成参数时可查看预览，长预览保留末尾 32 KiB。支持展开的长输出可在原处阅读，也可打开独立阅读窗口。
- 收起计划评审后，点击标题卡即可继续标注、修改或执行。对已执行或已请求修改的版本，优先打开 Markdown 文件。文件不可用时可查看历史正文。

### 登录与文件变更

- GitHub Copilot 等设备登录流程会显示设备码，支持复制并打开登录页。已禁用的内置模型供应商可以重新启用。
- 修复 Windows 以盘符根目录作为项目后重启可能连不上本地服务的问题。修复同一命令连续编辑同一文件时遗漏变更、大型写入显示零新增行的问题。

## English

### Use a model on this computer from SSH or WSL

Suppose your model server listens on `127.0.0.1:3425` on Windows and your project lives in WSL. Update the remote environment, open **Local model gateway** for the distribution and choose **Use local gateway** for that provider. Studio forwards requests over the existing connection and adds credentials on Windows. Each SSH connection has its own settings too.

- **New or changed loopback providers start disabled.** Skip setup to keep working with files, terminals and other models. Public network settings are independent.
- **Authorize only trusted targets.** Gateway mode keeps that provider’s keys on this computer. Both sides handle prompts and responses, and the target can use your quota. **Use same remote address** connects directly from the target and may store keys there. Check for copies synced by earlier versions and rotate keys if needed.
- The gateway supports model discovery and HTTP streaming for OpenAI Responses and Chat Completions. Native Ollama, Anthropic Messages and WebSocket are currently unsupported. See the [SSH](https://github.com/the-snowpear/omp-studio/blob/v0.2.19/docs/ssh-workspaces.md#本机模型网关) and [WSL](https://github.com/the-snowpear/omp-studio/blob/v0.2.19/docs/wsl-workspaces.md#本机模型网关) guides.

### Find conversations, inspect tools and resume a review

- The sidebar groups conversations and branches by project and renders only entries near the viewport. Follow local setup, verification and recovery during startup or from the title bar after the workbench opens.
- Watch arguments appear for Write, Edit, Eval and Bash. Long previews show the last 32 KiB. Expand supported long outputs inline or open them in a separate reader.
- Select a collapsed plan’s title card to resume annotating, editing or executing a pending plan. After execution or a request for changes, the card opens the Markdown file, with the saved plan available if the file cannot be opened.

### Sign-in and file changes

- Device sign-in for GitHub Copilot and other providers shows the code and lets you copy it and open the login page. Disabled built-in providers can be enabled again.
- Fixed a local service startup failure after reopening a Windows drive root as a project, missing file changes after repeated edits in one command and incorrect zero line counts for large writes.

---

[完整变更 / Full diff](https://github.com/the-snowpear/omp-studio/compare/v0.2.18...v0.2.19) · [发布前验证范围 / Verification scope](https://github.com/the-snowpear/omp-studio/blob/v0.2.19/docs/reviews/v0.2.19-release-review.md) · [反馈问题 / Report an issue](https://github.com/the-snowpear/omp-studio/issues/new/choose)
