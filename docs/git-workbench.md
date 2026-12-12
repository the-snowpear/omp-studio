# Git、GitHub 与 GitLab 工作台

OMP Studio 将版本控制、代码审查与协作阅读集成在同一工作台中。常规 Git、GitHub 与 GitLab 操作由 Host / 桌面主进程直接执行，**不依赖 Runtime 是否正在运行**，打开项目即可使用。

---

## 1. Git 状态、暂存与提交

工作台提供完整的 **Git 面板** 与轻量的 **Git 快捷卡（Git Quick Card）**，均可停靠在侧栏、底栏或作为浮窗使用：

- **变更与暂存**：按文件查看工作区与暂存区改动，支持查看 Diff、按文件或片段（hunk）暂存/取消暂存与丢弃更改。
- **分支与提交历史**：支持创建、切换分支，并在提交图（Commit Graph）中浏览历史提交与改动详情。
- **对话回合变更联动**：在主对话中可随时打开 **Changes** 面板，按回合审核 Agent 刚刚改过的文件与 Diff；若配合 Time Travel 或会话回退使用，详见 [Time Travel](time-travel.md)。

---

## 2. 选择性提交（Selective Commit）

当一次任务产生多项混合改动时，可以通过以下任意入口启动 **选择性提交**：

- Git 面板工具栏；
- 对话的 **Changes** 面板；
- 在 Composer 中输入 `/commit`。

选择性提交由 Runtime 分析当前改动并生成可审核的分组提交草稿，确认后按组应用，避免把无关修改混进同一个 commit。

---

## 3. Git Worktree 与会话隔离

- **会话 Worktree**：支持为并行任务创建或附加独立 Git Worktree，避免多个 Agent 在同一工作目录互相覆盖。
- **恢复与合并**：可在工作区面板查看现有会话 Worktree、钩子进度与恢复范围；隔离任务完成后可选择以补丁或分支合并方式带回主分支。

---

## 4. GitHub 与 GitLab 协作

- **工作台内阅读**：在 Git 工作台中可直接浏览仓库的 Pull Request / Merge Request、Issue、提交记录与 **GitLab Pipelines**，支持自建 GitLab 实例域名。
- **对话引用胶囊**：在 Composer 中粘贴或选择提交、Issue、PR/MR（含 `mr://` 内部链接）会自动转为结构化引用胶囊，方便让 Agent 直接结合上下文审查或修复代码。
- **前提条件**：GitLab 阅读功能需要本机已安装并登录 `glab` CLI；macOS 若缺少 Xcode Command Line Tools，Git 操作会直接提示 `CAPABILITY_UNAVAILABLE` 而不会弹出系统安装框。
