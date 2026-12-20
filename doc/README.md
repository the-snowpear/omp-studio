# 工程笔记和待实施方案

[功能代码索引](feature-index.md) · [架构总览](../docs/architecture.md) · [文档目录](../docs/README.md)

## 当前实现

- [对话架构与维护指南](../docs/architecture/conversations/README.md) 串联桌面响应、内容渲染、会话目录和工具投影。四份设计稿、专项结果与早期合并计划已按主题归档在同一目录。
- [流式对话视觉规格](streaming-visual-spec.md) 规定消息、工具卡、计划入口和滚动行为。
- [工作台停靠设计](dock-panel-guidelines.md) 记录窗口布局的目标、约束和演进过程。

<a id="proposals"></a>

## 架构方案与实施进度

下表保留设计原文。文件工作台已有[首轮实现和验证记录](../docs/architecture/file-workbench.md)，Studio Connect 和本机模型网关仍在规划中。工作树、行号和“尚未纳入 Git”等表述对应各自的审查快照。

| 方案 | 要解决的问题 | 开发前先看 | 已有功能 |
| --- | --- | --- | --- |
| [文件工作台架构升级](file-workbench-architecture-plan.md) · [首轮实现](../docs/architecture/file-workbench.md) | 统一语法识别、共享编辑、版本冲突、差异审阅与选区引用 | [保存与冲突](file-workbench-architecture-plan.md#saving)、[施工与回退](file-workbench-architecture-plan.md#delivery)、[联合验收](file-workbench-architecture-plan.md#acceptance) | [文件查看器](../docs/file-viewer.md)、[文件浏览器](../docs/file-browser.md) |
| [OMP Studio Connect](omp-studio-connect-plan.md) | 多端工作台、共享会话与真人协作 | [状态分区](omp-studio-connect-plan.md#state-scope)、[授权矩阵](omp-studio-connect-plan.md#policy)、[分阶段实施](omp-studio-connect-plan.md#slices) | [Web 工作台与控制权](../docs/web-ui.md) |
| [SSH 与 WSL 本机模型网关](remote-model-gateway.md) | 让获准的远端 Runtime 使用工作主机上的回环模型服务 | 先验证第 9 节列出的六项原型门禁，再接入目标配置和凭据授权 | [SSH 工作区](../docs/ssh-workspaces.md)、[WSL 工作区](../docs/wsl-workspaces.md) |

三份方案都涉及执行目标和连接生命周期。规划目标迁移时，一并核对[当前 Host 边界](../docs/architecture/runtime-bridge-and-host.md)与网关方案的路由撤销规则。

## 历史材料

[早期后端设计](BACKEND_FOUNDATION.md)、[前端接入草案](FRONTEND_INTEGRATION.md) 和 [real-conversation](real-conversation/) 保留当时的取舍。维护现有功能时，以 TypeScript 契约和当前架构专题为准。
