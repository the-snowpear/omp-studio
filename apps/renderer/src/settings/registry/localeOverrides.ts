import { GUI_SETTING_DEFINITIONS, type GuiSettingKey } from "@omp-studio/studio-protocol";
import { COMPUTER_SETTING_DEFINITIONS } from "../../computer/ComputerSettings";
import { TASK_DELEGATION_SETTINGS_DEFINITIONS } from "../TaskDelegationSettings";
import type { FeatureSettingKey } from "@omp-studio/studio-protocol";
import type { SettingsRegistryItem } from "@omp-studio/studio-protocol";

export type FeatureGroup = "interaction" | "context" | "tasks" | "voice" | "dictation" | "maintenance" | "permissions" | "models" | "experimental" | "auxiliary" | "shell" | "files";
export type Definition = { key: FeatureSettingKey; group: FeatureGroup; zh: string; en: string; hint: string; hintEn: string; options?: Array<[string, string, string]>; text?: boolean; list?: boolean; rules?: boolean; billed?: boolean; min?: number; max?: number; step?: number };
export const FEATURE_SETTINGS_DEFINITIONS: Definition[] = [
  { key: "providers.webKeyless", group: "models", zh: "免密钥联网服务", en: "Keyless web services", hint: "允许联网搜索和网页读取使用公共服务。", hintEn: "Allow search and page reading to use public services without a key." },
  { key: "mcp.builtinTransforms", group: "permissions", zh: "内置 MCP 转换", en: "Built-in MCP transforms", hint: "可用时使用内置工具替代 MCP 服务。", hintEn: "Use built-in tool implementations for supported servers." },
  { key: "mcp.evalNamespaces", group: "permissions", zh: "MCP Eval 命名空间", en: "MCP eval namespaces", hint: "将已连接服务器的工具提供给 JavaScript 和 Python Eval。", hintEn: "Expose connected server tools to JavaScript and Python eval." },
  { key: "task.agentPrewalkAuto", group: "tasks", zh: "子代理预走查规则", en: "Subagent prewalk rules", hint: "按代理名称设置 on、off 或模型模式。", hintEn: "Map each agent name to on, off or a model pattern." },
  { key: "task.crossInstance", group: "tasks", zh: "同目录实例发现", en: "Discover peer instances", hint: "在 agent://peers 中显示同一项目的其他 OMP 实例。", hintEn: "Discover other OMP instances in this project through agent://peers." },
  { key: "task.enableLsp", group: "tasks", zh: "子代理编辑时格式化与诊断", en: "Format and diagnose subagent edits", hint: "子代理始终可用共享 LSP 工具。此项控制编辑后的自动操作。", hintEn: "Subagents share LSP tools. This setting controls automatic actions after edits." },
  { key: "mnemopi.recallRelevance", group: "context", zh: "记忆召回相关性", en: "Memory recall relevance", hint: "使用评判模型筛选自动召回的记忆。", hintEn: "Use the judge model to filter automatically recalled memories.", options: [["off","关闭","Off"],["auto","自动","Auto"],["on","开启","On"]] },
  { key: "mnemopi.embeddingQueryPrefix", group: "context", zh: "嵌入查询前缀", en: "Embedding query prefix", hint: "给检索查询附加模型需要的指令前缀。", hintEn: "Prefix retrieval queries with the instruction expected by your embedding model.", text: true },
  { key: "mnemopi.embeddingInputType", group: "context", zh: "嵌入输入类型", en: "Embedding input type", hint: "传给嵌入供应商的 input_type。", hintEn: "The input_type sent to the embedding provider.", text: true },
  { key: "tools.intentTracing", group: "permissions", zh: "工具意图追踪", en: "Tool intent tracing", hint: "记录工具调用的意图。", hintEn: "Record the intent behind tool calls." },
  { key: "providers.cacheWarmingStrategy", group: "models", zh: "缓存预热策略", en: "Cache warming strategy", hint: "控制长工具调用期间的续期和缓存到期前的压缩。", hintEn: "Choose how to keep caches warm during long tool calls and before expiry.", options: [["auto","自动","Auto"],["keepalive","续期","Keep alive"],["compact","压缩","Compact"]] },
  { key: "binja.installDir", group: "files", zh: "Binary Ninja 安装目录", en: "Binary Ninja install directory", hint: "包含核心库的目录或 macOS .app；留空依次检查 BN_INSTALL_DIR、最近安装与默认位置。", hintEn: "Directory containing the core library, or the macOS .app. Leave empty to use BN_INSTALL_DIR, the last install, then default locations.", text: true },
  { key: "binja.python", group: "files", zh: "Binary Ninja Python", en: "Binary Ninja Python", hint: "能加载 Binary Ninja API 的 Python 3 解释器；留空自动检测。", hintEn: "Python 3 interpreter able to load the Binary Ninja API; leave empty to auto-detect.", text: true },
  { key: "tools.commands", group: "permissions", zh: "按需工具命令", en: "On-demand tool commands", hint: "把低频工具挂载为 Bash 命令，使用 --help 按需读取说明，减少每次请求携带的工具 schema。", hintEn: "Mount infrequent tools as Bash commands with on-demand --help, reducing tool schemas in each request." },
  { key: "tools.commandDocs", group: "permissions", zh: "工具命令说明", en: "Tool command documentation", hint: "选择系统提示中内联哪些命令说明。", hintEn: "Choose which command help is included in the system prompt.", options: [["inline", "全部内联", "All commands"], ["builtins", "仅内置工具", "Built-ins only"], ["catalog", "仅目录，按需读取", "Catalog only"]] },
  { key: "tools.commandInline", group: "permissions", zh: "额外内联命令", en: "Additional inline commands", hint: "每行一个 glob，如 mcp__context_mode_*；只在「仅内置工具」模式生效。", hintEn: "One glob per line, such as mcp__context_mode_*. Applies only with Built-ins only.", list: true },
  { key: "eval.tools.enabled", group: "permissions", zh: "Eval 定义工具", en: "Eval-defined tools", hint: "允许 Eval 用 Python @tool 或 JavaScript tool(fn) 定义工具，供 task、agent() 和 workpool() 子代理调用。", hintEn: "Let Eval define tools with Python @tool or JavaScript tool(fn), available to task, agent() and workpool() subagents." },
  { key: "mcp.shared", group: "permissions", zh: "共享 MCP 进程", en: "Shared MCP processes", hint: "通过 Daemon 复用服务器和工具目录；需要会话隔离的服务器保持独立。后续连接生效。", hintEn: "Reuse servers and tool catalogs through the daemon. Session-bound servers remain private. Applies to subsequent connections." },
  { key: "mcp.idleStopMinutes", group: "permissions", zh: "MCP 空闲停止（分钟）", en: "MCP idle stop (minutes)", hint: "共享服务器空闲到期后停止，下次请求时重新启动。", hintEn: "Stop an unused shared server after this interval; the next request starts it again.", min: 0, step: 1 },
  { key: "bash.reapBackground", group: "shell", zh: "检测遗留后台进程", en: "Detect leftover background processes", hint: "Agent 停止时检测遗留进程，可在服务面板接管或终止。", hintEn: "Detect processes left behind when the agent stops; adopt or terminate them in Services." },
  { key: "pty.notify", group: "shell", zh: "PTY 等待输入提醒", en: "PTY input notifications", hint: "当后台 PTY 等待键盘输入时提醒。", hintEn: "Notify when a background PTY waits for keyboard input.", options: [["on", "开启", "On"], ["off", "关闭", "Off"]] },
  { key: "models.noJudge", group: "auxiliary", zh: "Judge 只用当前 Provider", en: "Keep Judge on the session provider",
    hint: "Judge 角色的辅助调用只走当前会话正在用的 Provider，不跨到其他已配置的 Provider。Judge 本身仍会运行。",
    hintEn: "Judge-role auxiliary calls stay on the provider this session uses and never reach other configured providers. Judge itself still runs." },
  { key: "models.noSpotlight", group: "auxiliary", zh: "Spotlight 只用当前 Provider", en: "Keep Spotlight on the session provider",
    hint: "Spotlight 的评分调用只走当前会话的 Provider。是否启用 Spotlight 仍由实验设置决定。",
    hintEn: "Spotlight scoring calls stay on this session's provider. Whether Spotlight runs is still up to the experiment setting." },
  { key: "models.offline", group: "auxiliary", zh: "辅助请求限定当前 Provider", en: "Auxiliary requests: session provider only",
    hint: "同时应用上面两项限制。这是辅助模型的 Provider 使用政策，不会断开网络，也不影响主对话模型；语音转写同样遵守。",
    hintEn: "Applies both restrictions above. A provider policy for auxiliary models: it does not go offline, does not touch the main chat model, and dictation follows it too." },
  { key: "find.verifyModel", group: "auxiliary", zh: "Find 段落校验模型", en: "Find verification model",
    hint: "find 校验段落时先试这个模型（如 openrouter/liquid/d1-ultra），再回到 judge 角色；文件名与草图排序仍由 judge 负责。留空则全部由 judge 校验。",
    hintEn: "Tried first when find verifies passages (e.g. openrouter/liquid/d1-ultra), before the judge role; filename and sketch ranking stay on judge. Empty: judge verifies too.", text: true },
  { key: "find.hitThreshold", group: "auxiliary", zh: "Find 命中阈值", en: "Find hit threshold",
    hint: "段落校验概率达到该值才算命中，也是列出行范围的下限。不同校验模型校准不同；未设置时用内置阈值。",
    hintEn: "Verified-passage probability needed for a hit, and the floor for listed line ranges. Decision models calibrate differently; unset keeps the built-in threshold.", min: 0, max: 1, step: 0.05 },
  { key: "encourageEdits", group: "tasks", zh: "改文件必须用 edit 工具", en: "Require the edit tool",
    hint: "系统提示要求修改文件时使用 edit 工具，禁止用 sed / perl / python 改写；关闭则省略这条指引。",
    hintEn: "The system prompt requires the edit tool for file changes and forbids sed/perl/python rewrites. Off omits that guidance." },
  { key: "commit.enabled", group: "tasks", zh: "选择性提交", en: "Selective commit",
    hint: "启用 /commit 与提交预载：只提交本 Agent 及其子 Agent 写下的行。关闭后选择性提交面板不可用，普通 Git 提交不受影响。",
    hintEn: "Enables /commit and the commit prelude: commit only lines this agent and its subagents wrote. Off disables the selective-commit panel; regular Git commits are unaffected." },
  { key: "todo.midRunNudges", group: "tasks", zh: "长回合待办提醒", en: "Mid-run todo nudges",
    hint: "回合持续改动时，多久提醒一次更新待办列表。",
    hintEn: "How often a long turn is reminded to update its todo list while it keeps changing things.",
    options: [["off", "关闭", "Off"], ["capped", "有上限（12 次改动后，最多两次）", "Capped (after 12 changes, at most twice)"], ["backoff", "间隔翻倍（12、24、48…）", "Backoff (12, 24, 48 …)"]] },
  { key: "ttsr.repeatMode", group: "context", zh: "TTSR 规则重复方式", en: "TTSR repeat mode",
    hint: "规则在一个会话里只触发一次，还是隔若干条消息后可以再次触发。",
    hintEn: "Whether a rule fires once per session, or may fire again after a message gap.",
    options: [["once", "每个会话一次", "Once per session"], ["after-gap", "隔几条消息后可再次触发", "Again after a message gap"]] },
  { key: "shellPath", group: "shell", zh: "Shell 程序路径", en: "Shell executable",
    hint: "Bash 工具使用的 Shell 可执行文件；留空沿用原生默认。", hintEn: "Shell executable used by the bash tool; empty keeps the native default.", text: true },
  { key: "bash.allowedEnvVars", group: "shell", zh: "允许的命令前缀变量", en: "Allowed command env prefixes",
    hint: "匹配 allow 审批规则时，允许出现在命令开头的 KEY=VALUE 变量名（精确名称、无通配，每行一个）。任意值都会被接受，只列无害的构建 / 测试变量；PATH、LD_PRELOAD、BASH_ENV、*_RUNNER、*_WRAPPER 这类会改变执行的变量能执行任意命令。",
    hintEn: "Exact variable names (no wildcards, one per line) allowed as leading KEY=VALUE when matching allow rules. Any value is accepted, so list only benign build/test variables; PATH, LD_PRELOAD, BASH_ENV, *_RUNNER or *_WRAPPER allow arbitrary execution.", list: true },
  { key: "bash.patterns", group: "shell", zh: "Bash 审批规则", en: "Bash approval rules",
    hint: "按顺序匹配的命令审批规则，只支持 * 通配；项目规则排在用户规则之前。", hintEn: "Ordered command approval rules; only * wildcards. Project rules come before user rules.", rules: true },
  { key: "magicKeywords.enabled", group: "interaction", zh: "魔法关键词", en: "Magic keywords", hint: "允许独立关键词调整当前任务的执行策略。", hintEn: "Allow standalone keywords to adjust the current task's execution strategy." },
  { key: "magicKeywords.chillax", group: "interaction", zh: "Chillax 关键词", en: "Chillax keyword", hint: "chillax 让支持的模型使用最低推理档位并简短回答。", hintEn: "chillax requests the lowest supported reasoning effort and brief replies." },
  {
    "key": "out.enabled",
    "group": "interaction",
    "zh": "中途回复",
    "en": "Interim replies",
    "hint": "允许 Agent 通过 out:// 回复并继续当前任务。",
    "hintEn": "Allow out:// replies while the current task keeps running."
  },
  {
    "key": "btw.inject",
    "group": "interaction",
    "zh": "BTW 注入主会话",
    "en": "BTW steering injection",
    "hint": "旁路回答可生成纠偏建议，由你点击后发送给主会话。",
    "hintEn": "Offer steering suggestions in side answers; send them to the main session explicitly."
  },
  {
    "key": "composer.predictionAlternatives",
    "group": "interaction",
    "zh": "多条消息建议",
    "en": "Prediction alternatives",
    "hint": "同一次预测最多生成四条候选；接受只填入草稿。",
    "hintEn": "Offer up to four choices from one prediction request; accepting only fills the draft."
  },
  {
    "key": "display.shellVisualization",
    "group": "interaction",
    "zh": "Shell 执行可视化",
    "en": "Shell visualization",
    "hint": "查看原始命令或伪代码、变量和执行回放。",
    "hintEn": "Inspect Raw or Pseudo source, values and execution history."
  },
  {
    "key": "title.refreshAfterPrompts",
    "group": "interaction",
    "zh": "标题检查间隔",
    "en": "Title refresh interval",
    "hint": "每 N 条用户消息检查自动标题；0 关闭，手动标题保留。会调用 judge。",
    "hintEn": "Check generated titles every N user prompts; 0 disables it. User titles stay unchanged. Uses the judge.",
    "min": 0,
    "max": 1000000,
    "step": 1
  },
  {
    "key": "display.advisorCollapsedLines",
    "group": "tasks",
    "zh": "Advisor 折叠预览行数",
    "en": "Collapsed advisor lines",
    "hint": "0 显示完整预览。",
    "hintEn": "0 keeps the full preview.",
    "min": 0,
    "max": 1000000,
    "step": 1
  },
  {
    "key": "task.perCallModel",
    "group": "tasks",
    "zh": "单次任务模型选择",
    "en": "Per-call task models",
    "hint": "只允许原生配置授权的精确模型；项目配置只能收紧范围。",
    "hintEn": "Only exact models granted by native configuration; project settings can only narrow it.",
    "options": [
      [
        "off",
        "关闭",
        "Off"
      ],
      [
        "eval",
        "仅 Eval",
        "Eval only"
      ],
      [
        "on",
        "开启",
        "On"
      ]
    ]
  },
  {
    "key": "task.perCallModelAllow",
    "group": "tasks",
    "zh": "单次模型限制列表",
    "en": "Per-call model allowlist",
    "hint": "每行一个 provider/model；空列表沿用原生授权范围。",
    "hintEn": "One provider/model per line; an empty list keeps the native grant scope.",
    "list": true
  },
  {
    "key": "task.workerThreads",
    "group": "tasks",
    "zh": "子 Agent 工作线程上限",
    "en": "Subagent worker limit",
    "hint": "0 全部在主线程；9 个并发任务起启用工作线程。",
    "hintEn": "0 keeps agents on the main thread; workers join at nine concurrent agents.",
    "min": 0,
    "max": 1000000,
    "step": 1
  },
  {
    "key": "ovnfs.path",
    "group": "tasks",
    "zh": "ovnfs 程序路径",
    "en": "ovnfs executable",
    "hint": "留空使用 PATH 中的 ovnfs；auto 隔离会自动使用可用的 ovnfs。",
    "hintEn": "An empty path uses ovnfs on PATH; automatic isolation uses it when available.",
    "text": true
  },
  {
    "key": "prewalk.from",
    "group": "tasks",
    "zh": "Prewalk 规划模型",
    "en": "Prewalk planning model",
    "hint": "重启规划使用的模型或角色。",
    "hintEn": "Model or role used when restarting planning.",
    "text": true
  },
  {
    "key": "prewalk.into",
    "group": "tasks",
    "zh": "Prewalk 交接模型",
    "en": "Prewalk handoff model",
    "hint": "首次编辑后继续工作的模型或角色。",
    "hintEn": "Model or role that continues after the first edit.",
    "text": true
  },
  {
    "key": "retry.rateLimitWalksChain",
    "group": "models",
    "zh": "限流时立即尝试备用模型",
    "en": "Walk fallback chain on rate limits",
    "hint": "按原生规则在 429 后尝试已配置的备用链。",
    "hintEn": "Use the configured fallback chain on eligible 429 responses."
  },
  {
    "key": "providers.openaiResponsesWebsockets",
    "group": "models",
    "zh": "Responses WebSocket",
    "en": "Responses WebSockets",
    "hint": "为原生目录支持的标准 Responses 模型启用 WebSocket；失败回退 HTTP。",
    "hintEn": "Use WebSockets for supported standard Responses models, with native HTTP fallback."
  },
  {
    "key": "providers.openai-codex.daybreak",
    "group": "models",
    "zh": "Codex Daybreak Blue",
    "en": "Codex Daybreak Blue",
    "hint": "使用符合资格账户的原生访问计划。",
    "hintEn": "Use the native access program on eligible accounts."
  },
  {
    "key": "judgment.attemptTimeoutMs",
    "group": "models",
    "zh": "Judge 候选预算（毫秒）",
    "en": "Judge candidate budget (ms)",
    "hint": "配置备用模型时，每个候选的请求预算；没有备用链时不截断单个慢请求。",
    "hintEn": "Per-candidate deadline when fallbacks exist; a lone slow judge is not cut off.",
    "min": 1,
    "max": 1000000,
    "step": 1
  },
  {
    "key": "skills.manualSkills",
    "group": "context",
    "zh": "仅手动调用的 Skills",
    "en": "Manually invoked skills",
    "hint": "每行一个 glob；从模型目录隐藏匹配技能，保留手动调用。",
    "hintEn": "One glob per line; hide matching skills from the model catalog while keeping manual invocation.",
    "list": true
  },
  {
    "key": "hindsight.globalScope",
    "group": "context",
    "zh": "Hindsight 全局记忆",
    "en": "Hindsight global memories",
    "hint": "允许 retain / learn 保存跨项目记忆；需要 global 或 per-project-tagged 范围。",
    "hintEn": "Allow retain/learn memories shared across projects; requires global or per-project-tagged scoping."
  },
  {
    "key": "tools.commandNotices",
    "group": "interaction",
    "zh": "工具挂载通知",
    "en": "Tool mount notices",
    "hint": "显示 MCP 或扩展工具挂载及移除的通知。",
    "hintEn": "Show MCP and extension tool mount/unmount notices."
  },
  {
    "key": "spotlight.experiment.enabled",
    "group": "experimental",
    "zh": "Spotlight 实验",
    "en": "Spotlight experiment",
    "hint": "使用 Stencil Spotlight 整理工具输出和排序搜索结果，并记录到会话。",
    "hintEn": "Use Stencil Spotlight to shape tool output and rank search results, recorded in the session."
  },
  {
    "key": "spotlight.url",
    "group": "experimental",
    "zh": "Spotlight 服务地址",
    "en": "Spotlight service URL",
    "hint": "启用实验时使用的评分服务地址。",
    "hintEn": "Scoring service used while the experiment is enabled.",
    "text": true
  },
  {
    "key": "spotlight.model",
    "group": "experimental",
    "zh": "Spotlight 模型",
    "en": "Spotlight model",
    "hint": "评分服务的模型标识。",
    "hintEn": "Model identifier used by the scoring service.",
    "text": true
  },
  {
    "key": "spotlight.thinking",
    "group": "experimental",
    "zh": "Spotlight 推理档位",
    "en": "Spotlight reasoning",
    "hint": "评分请求的推理档位。",
    "hintEn": "Reasoning effort of scoring requests.",
    "options": [
      [
        "low",
        "low",
        "low"
      ],
      [
        "med",
        "med",
        "med"
      ],
      [
        "high",
        "high",
        "high"
      ],
      [
        "max",
        "max",
        "max"
      ]
    ]
  },
  {
    "key": "spotlight.timeoutMs",
    "group": "experimental",
    "zh": "Spotlight 超时（毫秒）",
    "en": "Spotlight timeout (ms)",
    "hint": "超时后使用原生未评分规则。",
    "hintEn": "Use native unranked rules after the deadline.",
    "min": 1,
    "max": 1000000,
    "step": 1
  },
  {
    "key": "spotlight.experiment.holdout",
    "group": "experimental",
    "zh": "Spotlight 对照比例",
    "en": "Spotlight holdout share",
    "hint": "保留原始工具结果的对照样本比例。",
    "hintEn": "Share of control samples that keep original tool results.",
    "min": 0,
    "max": 1,
    "step": 0.05
  },
  {
    "key": "spotlight.experiment.scoreFree",
    "group": "experimental",
    "zh": "Spotlight 无评分比例",
    "en": "Spotlight score-free share",
    "hint": "用未评分规则整理输出的样本比例。",
    "hintEn": "Share shaped using unranked rules.",
    "min": 0,
    "max": 1,
    "step": 0.05
  },
  {
    "key": "spotlight.experiment.tools",
    "group": "experimental",
    "zh": "Spotlight 工具范围",
    "en": "Spotlight tool scope",
    "hint": "每行一个工具名；* 表示全部工具。",
    "hintEn": "One tool name per line; * covers every tool.",
    "list": true
  },
  ...TASK_DELEGATION_SETTINGS_DEFINITIONS,
  { key: "composer.predictions", group: "interaction", zh: "下一条消息建议", en: "Next-message suggestions", hint: "回答结束后，用当前模型预测下一条消息。会额外调用模型并计入用量；接受建议只填入草稿。", hintEn: "After a reply, predict your next message with the current model. Billed separately; accepting only fills the draft." },
  { key: "contextFiles.extra", group: "context", zh: "额外指令文件", en: "Extra instruction files", hint: "每行一个文件名，与原有项目指令一起加载；下次重新加载上下文时生效。", hintEn: "One filename per line, loaded alongside project instructions when context is reloaded." },
  { key: "retry.fallbackOn", group: "context", zh: "何时切换备用模型", en: "When to use fallbacks", hint: "限制模型候选链的切换条件，不改变当前配置的候选模型。", hintEn: "Limit fallback triggers without changing your model chain.", options: [["any", "所有可回退错误", "Any eligible error"], ["usage-limit", "仅配额不足", "Quota errors only"], ["except-usage-limit", "除配额不足之外", "Except quota errors"]] },
  { key: "task.structured", group: "tasks", zh: "结构化任务结果", en: "Structured task results", hint: "允许 task 使用结果 schema 和 yield；关闭时任务返回普通文本。", hintEn: "Enable task schemas and yield. When off, tasks return plain text." },
  { key: "bash.gitGuard", group: "tasks", zh: "保护共享 Git 工作区", en: "Protect shared Git checkouts", hint: "由原生 Bash 检查可能覆盖工作区文件的 Git 操作。", hintEn: "Native Bash checks Git operations that could overwrite workspace files." },
  { key: "worktree.onStart", group: "tasks", zh: "新会话工作目录", en: "New session directory", hint: "在当前目录开始，或创建独立 Worktree。已有会话不受影响。", hintEn: "Start here or create a dedicated worktree. Existing sessions are unchanged.", options: [["off", "当前工作区", "Current checkout"], ["ask", "创建时询问", "Ask when starting"], ["create", "创建独立 Worktree", "Create worktree"]] },
  { key: "worktree.onExit", group: "tasks", zh: "结束时的 Worktree", en: "Worktree on exit", hint: "强制移除会丢弃未提交改动及忽略的文件。分支上的提交仍保留。", hintEn: "Force removal discards uncommitted changes and ignored files. Commits on the branch remain.", options: [["keep", "保留", "Keep"], ["ask", "询问", "Ask"], ["remove", "清理安全项，其余询问", "Remove clean; ask otherwise"], ["force", "强制移除（丢弃未提交改动）", "Force remove (discard uncommitted changes)"]] },
  { key: "prewalk.auto", group: "tasks", zh: "自动 Prewalk", en: "Automatic prewalk", hint: "用 judge 角色判断每个新任务是否把难点集中在前面；开启后在第一次编辑时交给目标模型继续。需要原生 judge，会额外调用模型。", hintEn: "The judge role classifies whether each new task front-loads its hard reasoning; when on, the turn hands off to the target model at the first edit. Needs a native judge; billed separately.", options: [["off", "关闭", "Off"], ["suggest", "只判断不切换", "Suggest only"], ["on", "自动切换", "On"], ["escalate", "按难度升级规划模型", "Escalate for hard tasks"]] },
  { key: "prewalk.autoTarget", group: "tasks", zh: "Prewalk 目标模型", en: "Prewalk target", hint: "自动 Prewalk 在第一次编辑/写入时交接的模型或角色，例如 @initial（本轮初始模型）、@smol 或 provider/model。", hintEn: "Model or role auto-prewalk hands off to at the first edit/write, e.g. @initial (this turn’s original model), @smol or provider/model.", text: true },
  { key: "async.widgets", group: "tasks", zh: "后台任务实时小组件", en: "Live job widgets", hint: "为运行中的后台任务绘制实时图表/进度；由 widget 角色模型（默认 smol）为每个任务生成一次规格。", hintEn: "Draw live charts and meters for running background jobs. The widget model role (default smol) writes one spec per job." },
  ...COMPUTER_SETTING_DEFINITIONS.map(definition => ({ ...definition, group: "tasks" as const })),
  { key: "speech.speed", group: "voice", zh: "实时朗读速度", en: "Live speech speed", hint: "本地 Phonon 31M 朗读速度，1× 为正常速度。", hintEn: "Local Phonon 31M speech speed; 1× is normal.", min: .8, max: 1.3, step: .1 },
  { key: "tts.localSpeed", group: "voice", zh: "本地语音生成速度", en: "Local TTS speed", hint: "用于本地 TTS 生成，不改变云端语音服务。", hintEn: "Applies to local TTS, leaving cloud speech settings unchanged.", min: .8, max: 1.3, step: .1 },
  { key: "gc.compress", group: "maintenance", zh: "维护时压缩闲置会话", en: "Compress idle sessions during maintenance", hint: "使用 NTFS/APFS 透明压缩，压缩后仍可恢复和搜索；启用不会立即开始扫描。", hintEn: "Use NTFS/APFS compression. Sessions remain resumable and searchable; enabling does not start a scan." },
  { key: "gc.compressAfterDays", group: "maintenance", zh: "闲置天数", en: "Idle days", hint: "只处理超过此天数未活动的会话。", hintEn: "Only consider sessions idle for this many days.", min: 1, max: 3650, step: 1 },
  { key: "tools.restrictedFolders", group: "permissions", zh: "逐次审批的受限目录", en: "Restricted folders", hint: "每行一个目录。目录及其后代的操作每次都需明确批准，yolo、记住授权和会话批准也不能绕过；从父目录递归搜索同样可能触发。删除限制仅在显式保存后生效。", hintEn: "One folder per line. Every action in its tree needs explicit approval, even in yolo or with remembered grants. Recursive searches from a parent can also require approval. Removal applies only after saving.", list: true },
  { key: "extensionHandlers.modeControl", group: "permissions", zh: "允许扩展切换会话模式", en: "Allow extension mode control", hint: "扩展可直接切换 Plan、Vibe、Goal、Loop；遵守原生冲突和忙碌限制，不会自动发送提示词。", hintEn: "Extensions may switch Plan, Vibe, Goal and Loop through native controls, respecting busy/conflict rules without submitting a prompt." },
  { key: "recap.enabled", group: "interaction", zh: "空闲回顾", en: "Idle recap", hint: "显式开启后，空闲时额外调用模型生成回顾并计费。草稿、待答交互或隐藏对话会阻止执行；回顾保存在原生历史。", hintEn: "Opt in to an extra billed model request that summarizes an idle session. Drafts, pending interactions and hidden conversations block it; recaps are saved in native history.", billed: true },
  { key: "recap.idleSeconds", group: "interaction", zh: "回顾等待时间（秒）", en: "Recap delay (seconds)", hint: "从会话安静且无草稿时开始等待。", hintEn: "Wait after the session is quiet with no draft.", min: 1, max: 3600, step: 1 },
  { key: "compaction.idleEnabled", group: "context", zh: "空闲压缩", en: "Idle compaction", hint: "显式开启后，原生调度器在没有后台唤醒、草稿或交互时压缩超阈值的上下文；会额外调用模型并计费。", hintEn: "Opt in to billed native compaction above the threshold, only when no background wake, draft or interaction is pending.", billed: true },
  { key: "compaction.idleThresholdTokens", group: "context", zh: "空闲压缩阈值（tokens）", en: "Idle compaction threshold (tokens)", hint: "低于阈值不会运行空闲压缩。", hintEn: "Idle compaction stays off below this threshold.", min: 1, max: 100000000, step: 1000 },
  { key: "compaction.idleTimeoutSeconds", group: "context", zh: "空闲压缩等待时间（秒）", en: "Idle compaction delay (seconds)", hint: "1 小时缓存会改为在缓存到期前压缩；5 分钟缓存仍遵守等待时间，可能产生冷缓存费用。", hintEn: "A one-hour cache compacts before expiry; a five-minute cache keeps this delay and may incur a cold-prefix read.", min: 60, max: 3600, step: 1 },
  { key: "gc.autoCompress", group: "maintenance", zh: "后台自动压缩闲置会话", en: "Automatic idle-session compression", hint: "开启后启动时最多每天运行一次低优先级 NTFS/APFS 压缩。使用原生锁；不支持或无收益时跳过并记录原因。", hintEn: "At launch, run low-priority native NTFS/APFS compression at most once daily. Native locks prevent duplicates; unsupported or ineffective volumes are skipped with a reason." },
  { key: "session.worktreeScope", group: "tasks", zh: "恢复会话的目录范围", en: "Resume directory scope", hint: "选择只看本目录，或包含同仓库的关联 Worktree；不会跨其他项目。", hintEn: "Show only this directory, or related worktrees of the same repository; never unrelated projects.", options: [["directory", "本目录", "This directory"], ["repo", "仓库 Worktree", "Repository worktrees"]] },
  { key: "generate_image.enabled", group: "models", zh: "对话中允许生成图片", en: "Image generation in chat", hint: "为对话开放 generate_image 工具：按 Image 角色及其备用链挑选生图模型。媒体工作台与画布不受此开关影响。生成会调用付费接口。", hintEn: "Expose the generate_image tool in chat. It picks a model from the Image role and its fallbacks. Media workbench and canvas do not depend on this switch. Generation calls a billed API.", billed: true },
  { key: "speechgen.enabled", group: "models", zh: "对话中允许生成语音文件", en: "Speech files in chat", hint: "为对话开放 tts 工具，用本机 Phonon 或 xAI Grok Voice 合成语音文件。", hintEn: "Expose the tts tool in chat to synthesize speech files with on-device Phonon or xAI Grok Voice." },
  { key: "stt.enabled", group: "dictation", zh: "启用语音输入", en: "Enable voice input", hint: "点击麦克风只填草稿；按住空格或使用切换快捷键也可听写。离开时立即停麦，未完成内容只保留在本次应用内存中。", hintEn: "Click to dictate into the draft, hold Space, or use the toggle shortcut. Leaving stops the microphone and retains unfinished audio only in this app's memory." },
  { key: "stt.language", group: "dictation", zh: "听写语言", en: "Dictation language", hint: "中文与英文技术词混说请选择中文，并使用支持中文的 dictation 角色模型。语言设置不会改变模型本身的语言能力。", hintEn: "Use Chinese with a compatible dictation model for mixed Chinese and English. This setting cannot add language support to a model.", options: [["zh", "中文（可夹英文）", "Chinese (with English terms)"], ["en", "English", "English"], ["", "自动检测（模型需支持）", "Auto-detect (if supported)"]] },
  { key: "stt.submitTrigger", group: "dictation", zh: "按住 / 快捷键结束后", en: "After hold / shortcut dictation", hint: "默认只填草稿。自动发送只对按住或快捷键录音有效；点击麦克风、恢复录音、手动修改或中断后始终不自动发送。", hintEn: "Draft only by default. Automatic submission applies only to hold or toggle capture, never clicks, recovery, manual edits or interruptions.", options: [["never", "只填草稿，不自动发送", "Fill draft, never auto-submit"], ["release", "松开后发送（至少两个词）", "Submit on release (at least two words)"], ["release-complete", "松开后发送完整句", "Submit complete sentences on release"], ["say-submit", "说出句尾提交指令", "Say the final submit command"]] },
];

export interface RegistryLocaleCopy { zh: string; en: string; descriptionZh: string; descriptionEn: string; options?: Readonly<Record<string, readonly [string, string]>> }
const pairs = (rows: Record<string, [string, string]>): Readonly<Record<string, readonly [string, string]>> => rows;
/** Studio-owned Chinese/English copy for upstream keys whose native labels are not product copy. */
export const SETTINGS_REGISTRY_LOCALES: Readonly<Record<string, RegistryLocaleCopy>> = {
  "images.noAutoResize": { zh: "保留原始图片尺寸", en: "Keep original image dimensions", descriptionZh: "不自动缩放发给模型的图片。", descriptionEn: "Do not automatically resize images sent to the model." },
  "display.toolActivity": { zh: "显示工具活动", en: "Show tool activity", descriptionZh: "控制对话中工具执行状态的显示。", descriptionEn: "Show or hide tool execution status in conversations." },
  "providers.fetch": { zh: "网页读取服务", en: "Web page reader", descriptionZh: "自动模式优先本地读取，再尝试已配置的网页服务。", descriptionEn: "Try the local reader first, then the configured page-reading services.", options: pairs({ auto: ["自动", "Auto"], local: ["本地读取", "Local reader"], parallel: ["Parallel", "Parallel"], firecrawl: ["Firecrawl", "Firecrawl"], jina: ["Jina", "Jina"] }) },
  "telemetry.otlpExportEnabled": { zh: "OTLP 导出", en: "OTLP export", descriptionZh: "使用 OTEL_* 端点导出 traces、logs 和 metrics；修改后需重启 Runtime。", descriptionEn: "Export traces, logs, and metrics using OTEL_* endpoints. Changes require a Runtime restart." },
  "secrets.enabled": { zh: "隐藏密钥", en: "Hide secrets", descriptionZh: "自动识别并隐藏输出中的敏感内容，也可强制开启或关闭。", descriptionEn: "Automatically detect and hide sensitive output, or force the behavior on or off.", options: pairs({ auto: ["自动", "Auto"], on: ["开启", "On"], off: ["关闭", "Off"] }) },
  "thinkingProgressUpdates": { zh: "思考进度更新", en: "Thinking progress updates", descriptionZh: "控制思考过程中的进度更新。", descriptionEn: "Control progress updates while the model is thinking." },
  "providers.anthropic.cacheKeepalive": { zh: "Anthropic 缓存续期", en: "Anthropic cache keepalive", descriptionZh: "在长时间操作期间维持 Anthropic 提示缓存。", descriptionEn: "Keep Anthropic prompt caches warm during long-running operations." },
  "tools.approvalKeys": { zh: "审批快捷键", en: "Approval shortcuts", descriptionZh: "选择审批请求可用的键盘操作。", descriptionEn: "Choose keyboard shortcuts available for approval prompts." },
  "input.confirmClear": { zh: "清空前确认", en: "Confirm before clearing", descriptionZh: "清空对话内容前要求确认。", descriptionEn: "Ask before clearing conversation content." },
  "input.confirmExit": { zh: "退出前确认", en: "Confirm before exiting", descriptionZh: "退出应用前要求确认。", descriptionEn: "Ask before exiting the application." },
  "input.confirmInterrupt": { zh: "中断前确认", en: "Confirm before interrupting", descriptionZh: "中断正在运行的任务前要求确认。", descriptionEn: "Ask before interrupting a running task." },
  "lsp.projectConfig": { zh: "读取项目 LSP 配置", en: "Read project LSP configuration", descriptionZh: "允许从工作区加载 LSP 配置。", descriptionEn: "Allow LSP configuration to be loaded from the workspace." },
  "lsp.localBinaries": { zh: "使用项目本地 LSP 程序", en: "Use workspace-local LSP binaries", descriptionZh: "允许使用项目提供的语言服务器程序。", descriptionEn: "Allow language-server executables provided by the workspace." },
  "lsp.workspaceDiagnostics": { zh: "工作区诊断", en: "Workspace diagnostics", descriptionZh: "启用工作区范围的语言服务诊断。", descriptionEn: "Enable workspace-wide language-service diagnostics." },
  "eval.envPassthrough.names": { zh: "Eval 环境变量白名单", en: "Eval environment variable allowlist", descriptionZh: "允许传递给 Eval 子进程的精确环境变量名。", descriptionEn: "Exact environment variable names allowed in Eval subprocesses." },
  "eval.envPassthrough.prefixes": { zh: "Eval 环境变量前缀", en: "Eval environment variable prefixes", descriptionZh: "允许传递给 Eval 子进程的环境变量名前缀。", descriptionEn: "Environment variable name prefixes allowed in Eval subprocesses." },
  "compaction.handoffTimeoutSeconds": { zh: "压缩交接超时", en: "Compaction handoff timeout", descriptionZh: "等待压缩交接完成的最长时间（秒）。", descriptionEn: "Maximum time to wait for a compaction handoff, in seconds." },
  "compaction.summaryMaxTokens": { zh: "压缩摘要上限", en: "Compaction summary token limit", descriptionZh: "限制压缩摘要的 token 数。", descriptionEn: "Limit the number of tokens used for compaction summaries." },
  "find.timeoutMs": { zh: "Find 超时", en: "Find timeout", descriptionZh: "限制 Find 操作的运行时间（毫秒）。", descriptionEn: "Limit how long a Find operation runs, in milliseconds." },
  "wait.idleTimeout": { zh: "等待空闲超时", en: "Wait idle timeout", descriptionZh: "等待运行状态转为空闲的最长时间。", descriptionEn: "Maximum time to wait for a running task to become idle." },
  "git.childRepoDiscovery": { zh: "发现嵌套 Git 仓库", en: "Discover nested Git repositories", descriptionZh: "控制工作区扫描是否发现子目录中的仓库。", descriptionEn: "Discover repositories nested below the workspace root." },
  "images.questionRouting": { zh: "图片问题模型路由", en: "Image question routing", descriptionZh: "选择处理图片理解请求的模型路由方式。", descriptionEn: "Choose how image-understanding requests are routed." },
  "codexResets.expirySalvage": { zh: "回收即将到期的 Codex 重置额度", en: "Salvage expiring Codex resets", descriptionZh: "控制是否使用即将到期的额度重置项。", descriptionEn: "Choose whether to use reset credits that are about to expire." },
  "providers.openaiExternalWebAccess": { zh: "允许 OpenAI 外部联网", en: "Allow OpenAI external web access", descriptionZh: "控制 OpenAI 模型请求是否可使用外部联网能力。", descriptionEn: "Control whether OpenAI model requests may use external web access." },
  "startup.modelScopeNotice": { zh: "启动时提示模型配置范围", en: "Show model-scope notice at startup", descriptionZh: "在启动时显示模型配置适用范围的提示。", descriptionEn: "Show a notice about model configuration scope at startup." },
  "launch.ownerNotifications": { zh: "通知任务所有者", en: "Notify task owners", descriptionZh: "后台任务状态变化时通知所属会话。", descriptionEn: "Notify the owning session when a background task changes state." },
  "prewalk.escalateTimeoutMs": { zh: "Prewalk 难度升级超时", en: "Prewalk escalation timeout", descriptionZh: "限制规划难度升级检查的等待时间（毫秒）。", descriptionEn: "Limit the time spent checking whether planning should escalate, in milliseconds." },
  "ssh.multiplexing": { zh: "SSH 连接复用", en: "SSH connection multiplexing", descriptionZh: "复用 SSH 连接以减少重复连接开销。", descriptionEn: "Reuse SSH connections to reduce repeated connection overhead." },
  "hindsight.mentalModelMaxTokens": { zh: "Hindsight 心智模型 token 上限", en: "Hindsight mental-model token limit", descriptionZh: "限制 Hindsight 心智模型使用的 token 数。", descriptionEn: "Limit the tokens used for Hindsight mental models." },
  "tier.devin": { zh: "Devin 服务档位", en: "Devin service tier", descriptionZh: "指定 Devin 任务的服务档位。", descriptionEn: "Choose the service tier for Devin tasks." },
  "act.enabled": { zh: "启用 Act 工具", en: "Enable Act tool", descriptionZh: "允许 Agent 使用 Act 操作。", descriptionEn: "Allow the agent to use the Act operation." },
  "task.maxEffortByModel": { zh: "按模型设置任务推理强度", en: "Task effort by model", descriptionZh: "按模型覆盖子任务的最大推理强度。", descriptionEn: "Override the maximum reasoning effort for tasks by model." },
  "task.peerMessaging": { zh: "子代理间消息", en: "Peer-agent messaging", descriptionZh: "控制子代理之间是否可互相发送消息。", descriptionEn: "Control whether subagents can send messages to one another." },
  "live.sleepPrevention": { zh: "实时模式防止休眠", en: "Prevent sleep during live sessions", descriptionZh: "实时语音连接期间保持系统或屏幕唤醒，仍可手动锁屏。", descriptionEn: "Keep the system or display awake while Live is connected. Manual locking remains available.", options: pairs({ off: ["关闭", "Off"], idle: ["防止系统休眠", "Keep system awake"], display: ["保持屏幕开启", "Keep display awake"] }) },
  "speech.cloud": { zh: "云端朗读（TTS）", en: "Cloud vocalization (TTS)", descriptionZh: "开启后，每段朗读文本都会上传到已配置的语音服务，由服务合成并返回音频。麦克风录音的上传由实时语音和听写各自控制。关闭后在本机合成。", descriptionEn: "Uploads each spoken text segment to your configured speech provider and plays the synthesized audio it returns. Live and dictation control their own microphone uploads. With this off, synthesis runs locally." },
  "images.urls.credentials": { zh: "图片来源凭据", en: "Image-source credentials", descriptionZh: "配置图片来源所需凭据；凭据值不会显示在 Studio 中。", descriptionEn: "Configure credentials for image sources. Credential values are never shown in Studio." },
  "hindsight.apiToken": { zh: "Hindsight API 令牌", en: "Hindsight API token", descriptionZh: "凭据通过专用的安全面板管理；此处只显示是否已配置。", descriptionEn: "Manage credentials in the dedicated secure panel; this setting only reports whether one is configured." },
  "auth.broker.token": { zh: "认证代理令牌", en: "Authentication broker token", descriptionZh: "令牌只显示配置状态，不返回明文。", descriptionEn: "Only configuration status is shown; the token is never returned." },
  "auth.encrypt": { zh: "凭据存储加密", en: "Credential storage encryption", descriptionZh: "只读诊断：是否启用原生凭据加密。Studio 不修改主密钥，也不解密凭据。", descriptionEn: "Read-only diagnostic for native credential encryption. Studio never changes the master key or decrypts credentials." },
  "mcp.allowedServers": { zh: "允许的 MCP 服务", en: "Allowed MCP servers", descriptionZh: "限定可连接的 MCP 服务名单。", descriptionEn: "Restrict which MCP servers may be connected." },
  "mcp.acpServers": { zh: "ACP 可用的 MCP 服务", en: "MCP servers available through ACP", descriptionZh: "选择向 ACP 客户端提供的 MCP 服务。", descriptionEn: "Choose MCP servers exposed to ACP clients." },
  "toolInterceptor.enabled": { zh: "启用工具拦截规则", en: "Enable tool interception", descriptionZh: "按已配置的规则拦截工具调用。", descriptionEn: "Intercept tool calls according to the configured rules." },
  "toolInterceptor.rules": { zh: "工具拦截规则", en: "Tool interception rules", descriptionZh: "按工具、审批策略、正则或 judge 问题匹配，可建议改用其他工具。按所选配置层编辑并保留路径分组。", descriptionEn: "Match by tool, approval policy, regex or judge question, with optional tool suggestions. Edit the selected layer and preserve path groups." },
  "gitlab.enabled": { zh: "启用 GitLab 工具", en: "Enable GitLab tools", descriptionZh: "向 Agent 提供 GitLab 集成工具。", descriptionEn: "Make GitLab integration tools available to the agent." },
  "auth.broker.url": { zh: "认证代理地址", en: "Authentication broker URL", descriptionZh: "指定原生认证代理的服务地址。", descriptionEn: "Set the native authentication broker endpoint." },
  "auth.accountPolicies": { zh: "账户使用策略", en: "Account policies", descriptionZh: "配置原生账户的使用限制。", descriptionEn: "Configure usage policies for native accounts." },
  "live.apiKey": { zh: "实时服务 API 密钥", en: "Live endpoint API key", descriptionZh: "只发送给所配置的实时服务；此处不返回密钥明文。", descriptionEn: "Sent only to the configured live endpoint. The plaintext key is never returned." },
  "compaction.modelThresholds": { zh: "模型专属压缩阈值", en: "Per-model compaction thresholds", descriptionZh: "请通过模型压缩编辑器修改，以确认上下文窗口与价格变化。", descriptionEn: "Use the model compaction editor to confirm context-window and pricing changes." },
  "task.agentAccountPools": { zh: "子代理账户池", en: "Subagent account pools", descriptionZh: "为不同子代理配置可用的原生账户身份。", descriptionEn: "Configure native account identities available to each subagent." },
};

const OPTION_LABELS: Readonly<Record<string, readonly [string, string]>> = {
  auto: ["自动", "Auto"], on: ["开启", "On"], off: ["关闭", "Off"], none: ["无", "None"], default: ["默认", "Default"],
  all: ["一次处理全部", "All at once"], "one-at-a-time": ["一次处理一条", "One at a time"], immediate: ["立即", "Immediately"], wait: ["当前工具完成后", "After the current tool"],
  detailed: ["详细", "Detailed"], concise: ["简洁", "Concise"], hidden: ["隐藏", "Hidden"], strict: ["严格", "Strict"],
  double: ["短时间内按两次", "Press twice"], confirm: ["显示确认对话框", "Ask for confirmation"], active: ["仅当前模型", "Active model only"],
  low: ["低", "Low"], med: ["中", "Medium"], medium: ["适中", "Balanced"], high: ["高", "High"], max: ["最高", "Maximum"],
  minimal: ["最低", "Minimal"], xhigh: ["极高", "Extra high"], priority: ["优先", "Priority"], friendly: ["友好", "Friendly"], pragmatic: ["务实", "Pragmatic"],
  local: ["本地", "Local"], global: ["全局", "Global"], "per-project": ["按项目", "Per project"], "per-project-tagged": ["按项目并共享召回", "Per project with shared recall"],
  prompt: ["询问", "Prompt"], compact: ["压缩", "Compact"], reset: ["新会话", "New session"], branch: ["分支合并", "Branch merge"], patch: ["补丁", "Patch"],
  ladder: ["阶梯等待", "Ladder"], "1m": ["1 分钟", "1 minute"], "5m": ["5 分钟", "5 minutes"], "15m": ["15 分钟", "15 minutes"], "30m": ["30 分钟", "30 minutes"], "1h": ["1 小时", "1 hour"],
  manual: ["手动", "Manual"], disabled: ["禁用", "Disabled"], enabled: ["启用", "Enabled"], inherit: ["继承", "Inherit"],
};
export function registryOptionLabel(value: string, language: "zh" | "en", fallback = value): string {
  return OPTION_LABELS[value]?.[language === "zh" ? 0 : 1] ?? fallback;
}

export function localizeRegistryItem(item: SettingsRegistryItem, language: "zh" | "en"): { label: string; description: string; options: Readonly<Record<string, readonly [string, string]>> | undefined } {
  const legacy = FEATURE_SETTINGS_DEFINITIONS.find(row => row.key === item.id);
  const gui = GUI_SETTING_DEFINITIONS[item.id as GuiSettingKey];
  const copy = SETTINGS_REGISTRY_LOCALES[item.id] ?? (legacy ? {
    zh: legacy.zh, en: legacy.en, descriptionZh: legacy.hint, descriptionEn: legacy.hintEn,
    options: legacy.options ? Object.fromEntries(legacy.options.map(([value, zh, en]) => [value, [zh, en] as const])) : undefined,
  } : gui ? { zh: gui.zh, en: gui.en, descriptionZh: "note" in gui ? gui.note : `配置${gui.zh}。`, descriptionEn: "noteEn" in gui ? gui.noteEn : `Configure ${gui.en.toLowerCase()}.` } : undefined);
  const options = copy?.options ?? Object.fromEntries((item.options ?? []).map(option => [option.value, [registryOptionLabel(option.value, "zh", option.label), registryOptionLabel(option.value, "en", option.label)] as const]));
  return copy
    ? { label: copy[language], description: language === "zh" ? copy.descriptionZh : copy.descriptionEn, options }
    : { label: item.label, description: item.description, options };
}
