# 模型配置自动适配

供应商设置中的模型编辑器会根据模型 ID、名称和 API 类型推荐容量参数与思考配置。灰色值表示推荐值，点击现有的「保存模型 / 保存更改」即应用；在供应商表单内编辑时，还需保存供应商，才会写入 `models.yml`。

## 推荐与来源

- 优先级为 **手工 > 端点明确返回的元数据 > 模型目录**。未获取到的字段保持缺省，由 Runtime 处理，不填入通用的容量数字。
- 同供应商、API、模型 ID 的精确匹配优先。跨供应商按同 ID、显式别名和规范化名称匹配，但必须使用兼容 API。有不同配置的候选时，先选择目录模型，或直接手填。
- 名称规范化只统一大小写、空白、下划线和点号等分隔符，保留日期、模型版本、量化和能力后缀。近似名称只提供候选，不直接套用。
- 每项显示「目录 / 端点 / 手工」来源。「恢复推荐」清除该项手工覆盖；「重新应用推荐」获取当前目录的建议，保留其他手工覆盖。
- 保存后的值固定。目录更新不改写 `models.yml`，也不改变已打开草稿。要采用新版参数，主动点击「重新应用推荐」并保存。

来源记录位于 agent 配置目录的 `studio-model-origins.v1.json`，按供应商、模型及字段保存原始来源与当时的参数，不包含凭证。重开时与 YAML 实际值比较：外部修改过的字段显示为手工。删除来源文件不影响 Runtime 配置，只会丢失来源标注。

## 思考配置和角色

支持 `effort`、`budget`、`google-level`、`anthropic-adaptive`、`anthropic-budget-effort` 五种 `thinking.mode`，以及 `efforts/defaultLevel/effortMap/supportsDisplay/requiresEffort`。请求参数编码和预算计算仍由 OMP 完成。

部分原生模型依赖 `effortRouting/effortBudgets` 等不能在 `models.yml` 中表达的内部信息。这些条目仅推荐容量参数，并说明思考配置限制；原生供应商继续使用 Runtime 的完整能力。

角色切换模型时，保留已明确选择的档位；不支持时按 `minimal → low → medium → high → xhigh → max` 的距离映射，同距选择较高档位，并显示映射结果。没有明确档位时采用新模型的 `defaultLevel`。明确关闭保存为 `:off`，与「Runtime 默认」区分；要求必须思考的模型使用最低可用档位。

角色的保存位置可以是全局、项目或当前会话。选择 `session` 时，角色覆盖和预设切换保存在会话中，不改写全局或项目的角色映射。恢复某个角色会重新取用继承的模型及推理档位。保存位置偏好本身仍是 OMP 设置。

## 会话剂量、模型指令与工具权限

- 只有原生声明 `supportsDoses` 的模型才能设置剂量。可在模型面板或 `/dose` 使用预设、倍率、组合和显式配方。换到不支持的模型时原配方暂停生效，`/dose off` 可清除。
- 模型指令是用户配置目录的 `model-instructions/` 和项目 `.omp/model-instructions/` 中的 Markdown 文件。同名文件优先使用项目版本，匹配和排除按 OMP 规则处理。它们与下文的系统模板分开管理。
- 文本工具调用默认关闭。在设置或 `/text-tools` 中核对当前模型，再决定是否授权。项目配置不能开启这一权限，普通工具的单次批准也不会授予持久权限。可针对当前模型关闭或恢复继承。

## 原生系统模板、授权目录与 Judge

模型角色区的“模型系统模板”编辑 `config.yml.systemPromptTemplates` 的 pattern→文件关联。匹配采用原生最长 substring 规则；实际匹配、来源、SYSTEM.md / SYSTEM_TEMPLATE.md 覆盖和 fallback 可在模型详情检查。文件内容沿用既有编辑器，保存采用 native 版本并原生重渲染；预览不会切换模型、调用付费接口或在 client 执行 Handlebars。这不是 slash 模板，也不是 `models.yml` 的模型 override。

“原生供应商目录”和账户登录使用当前 Runtime 的认证与 scoped discovery。Otari 等目录只显示该凭据真实获准的模型；Liquid 接 Judge 角色、凭据与既有评测，不作为聊天参数编辑器。Antigravity 等登录风险须经 GUI 中的原生 challenge 明确接受，Studio 不代答 yes。

使用 GitHub Copilot 等供应商的设备码登录时，支持该功能的 Runtime 会将设备码显示在发起登录的面板中。点击「复制并打开登录页」后，在浏览器中核对并完成授权。若无法访问剪贴板，可手动复制代码，再点「仅打开登录页」。授权期间请保留原面板，离开面板会取消本次登录。

账户详情分别显示 LiteLLM Key/User 的 USD 费用预算，以及 Token/百分比额度。未报告的金额保持未知。5h、weekly、Fable reset 策略分别写对应 native key；只读刷新不会自动兑券。手动兑换时先展开账户详情，选定该账户的具体重置券并确认。若账户、可用数量或凭据已变化，先刷新并重新选择；结果未确认时不要重复兑换。

## 更新和维护目录

内置基线目录由项目固定 OMP commit 的 `pi-catalog` 与 `catalog/model-overrides.json` / `catalog/model-aliases.json` 生成，正常应用构建不联网。

应用启动时会在后台非阻塞地按多源触发链自动拉取最新目录（带 6 小时缓存冷却；模型页的「检查并更新目录」立即强制拉取）：

1. **`models.dev`**（`https://models.dev/api.json`）——叠加在内置基线上，补充新模型及原厂上下文/输出上限、多模态、工具支持、价格与 `reasoning_options`；
2. **`OpenRouter`**（`https://openrouter.ai/api/v1/models`）——前者失败时自动切换，提取结构化 `reasoning.supported_efforts`、`default_effort`、`mandatory`、多模态与价格，并自动过滤 `0.9 × context_length` 占位输出上限和 `:batch`/`:tee` 等路由变体；
3. **`jsDelivr CDN`**（Studio 仓库目录镜像）→ **`GitHub Raw`**（本仓库 `main` 分支 `catalog/model-catalog-v1.json`）。

全部源都不可达时保留本地缓存（`studio-model-catalog.v1.json`），没有缓存则回退内置目录。

### 已配置自定义模型的自动补全

目录更新后，Studio 会对 `models.yml` 中已有的自定义模型行（`providers.<id>.models`）自动补全**严格缺失**的字段（如 `cost`、`input` 多模态、`maxTokens`、`contextWindow`、`reasoning`、`thinking`），且遵守以下护栏：

- **只补缺失，不覆盖**：任何已写出的字段（包括显式 `input: ["text"]` 或自定义价格）绝不改动；
- **仅限唯一精确匹配**：`ambiguous` 多候选条目跳过；
- **不碰 `modelOverrides`**：原生供应商覆盖项保持继承 OMP 原生目录；
- **本地供应商跳过价格**：`local: true` 的供应商不自动填 `cost`；
- **零扰动写入**：仅当实际新增了至少 1 个字段时，按 YAML AST 保留注释写入 `models.yml`，并把新增字段来源记录到 `studio-model-origins.v1.json`。

维护命令：

```bash
npm run models:catalog:generate
npm run models:catalog:check
node --test scripts/model-catalog.test.mjs
```

别名在 `catalog/model-aliases.json` 维护，键为 `供应商/API/模型ID`，值为别名数组；手工覆写在 `catalog/model-overrides.json`（`entries` 数组）维护。目录 JSON 和内置模块应由同一次生成提交，通过 PR 更新，不手工修改生成文件。

预览模式使用演示目录和本地交互，不读取或保存真实配置。输入 `glm-5` 可查看唯一匹配，输入 `glm-5-gateway` 可演示目录候选有不同参数时的选择流程。
