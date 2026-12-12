# 故障排查与诊断

遇到启动失败、Runtime 断连、SSH / Web 无法访问或更新异常时，优先按本指南收集日志并定位原因。

---

## 1. 日志与内置诊断中心

### 日志位置

- **Windows**：`%APPDATA%\omp-studio\logs\host-YYYY-MM-DD.log`
- **macOS**：`~/Library/Application Support/omp-studio/logs/host-YYYY-MM-DD.log`
- **Linux**：`$XDG_CONFIG_HOME/omp-studio/logs/host-YYYY-MM-DD.log`（默认 `~/.config/omp-studio/logs/`）
- **独立 Web Host 启动日志**：同目录下的 `shared-host.log`

### 应用内诊断中心

打开侧栏 **诊断中心（Diagnostics）** 可直接查看：

- 当前 Host / Runtime 版本、签名校验状态与连接状态；
- 各进程内存占用（主进程、渲染进程、Host、Runtime）；
- 一键导出维护/诊断信息包与打开日志目录。

---

## 2. Managed Runtime 启动失败或断连

### 现象：顶部出现 Runtime 断开横幅，或提示 `outcome_unknown`

- **原因**：Runtime 进程异常退出或 Bridge 管道断开。Host 会封存旧 epoch，并将已受理但未收到终态收据的写操作标记为 `outcome_unknown`。
- **处理**：
  1. 在诊断中心检查 `host-YYYY-MM-DD.log` 中 Runtime 退出码与 stderr 摘要。
  2. 先核对上一条写操作是否已实际生效（例如文件是否已修改），再点击重连或重新发送。

### 现象：提示 Runtime 签名校验失败或找不到版本

- **发布版**：在诊断中心执行 Runtime 修复/重装，或重新运行对应平台安装包；检查 `%LOCALAPPDATA%\omp-studio\runtimes`（macOS/Linux 在状态根 `runtimes/`）是否被安全软件隔离。
- **源码开发**：确认已按顺序执行 `npm run omp:overlay:apply`、`npm run omp:keys`（首次）与 `npm run omp:build:host`。

### 现象：Windows 上提示单实例锁或旧 Host 版本不匹配

- 若之前以独立后台模式启动了 Web Host（`omp-studio-web start`），桌面端检测到运行中的 Host 版本不一致时会提示停止旧服务。
- 运行 `omp-studio-web stop`（有活动任务时确认后用 `stop --force`），再重新打开桌面端。

---

## 3. 平台特有问题

### macOS

- **首次打开被拦截**：当前构建为 ad hoc 签名、未公证。在 **系统设置 → 隐私与安全性** 点击“仍要打开”，或执行：
  ```bash
  xattr -dr com.apple.quarantine "/Applications/OMP Studio.app"
  ```
- **更新后麦克风 / 文件夹 / 局域网权限再次弹窗**：每次更新会改变 ad hoc 签名，属正常现象，重新授权即可。
- **Git 报 `CAPABILITY_UNAVAILABLE`**：说明缺少 Xcode Command Line Tools，运行 `xcode-select --install`（Studio 故意不触发系统自动弹窗）。

### Linux

- **AppImage 无法启动 / 沙箱报错**：检查系统是否安装 FUSE 2 或支持 unprivileged user namespaces；详细参数与 deb 方案见 [Linux 安装与开发](linux.md)。

### Windows

- **SmartScreen 拦截安装器**：Windows Setup 未做 Authenticode 签名，确认来自官方 GitHub Release 后选择“仍要运行”。
- **源码运行 `启动生产版.cmd` 冲突**：先关闭其他正在运行的 OMP Studio 实例。

---

## 4. SSH、WSL 2 与 Web 工作台排查

- **SSH 工作区连不上或远端文件打不开**：确认远端已部署与当前平台架构匹配的 `omp-studio-remote` 运行环境且具备可执行权限；详见 [SSH 工作区](ssh-workspaces.md)。
- **WSL 2 项目无法访问**：确认目标发行版已启动且路径位于该发行版内；详见 [WSL 2 工作区](wsl-workspaces.md)。
- **Web 工作台无法输入 / 按钮灰掉**：检查当前设备是否持有控制权。另一端接管后本页会切为只读查看态，点击 **接管** 即可恢复写权限；详见 [Web 工作台](web-ui.md)。
- **局域网 HTTPS 证书报错**：主机局域网 IP 变化后需在设置中重新选择地址、导出 CA 证书并重新信任。

---

## 5. 界面卡顿、白屏或更新异常

- **低配设备卡顿或风扇高转**：在 **设置 → 外观 / 性能** 中降低光效档位（关闭环境光）或切换至低配性能档位（L1/L2）。
- **应用内更新下载卡住或重启后回滚**：应用更新采用原子交换与启动确认机制，失败会自动回滚到上一版本；详见 [应用内更新](updates.md)。
- **提交 Issue 时建议附带**：系统与架构、OMP Studio 版本、Runtime 版本、复现步骤，以及脱敏后的 `host-YYYY-MM-DD.log` 片段。**安全漏洞请勿发公开 Issue**，请遵循 [`SECURITY.md`](../SECURITY.md)。
