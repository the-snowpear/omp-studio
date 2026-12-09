import type { FeatureSettingKey } from "@omp-studio/studio-protocol";
import { COMPUTER_SETTING_DEFINITIONS } from "../../computer/ComputerSettings";
import { TASK_DELEGATION_SETTINGS_DEFINITIONS } from "../TaskDelegationSettings";

export type FeatureGroup = "interaction" | "context" | "tasks" | "voice" | "dictation" | "maintenance" | "permissions" | "models" | "experimental" | "auxiliary" | "shell" | "files";
export type Definition = { key: FeatureSettingKey; group: FeatureGroup; zh: string; en: string; hint: string; hintEn: string; options?: Array<[string, string, string]>; text?: boolean; list?: boolean; rules?: boolean; billed?: boolean; min?: number; max?: number; step?: number };
export const FEATURE_SETTINGS_DEFINITIONS: Definition[] = [
  { key: "providers.webKeyless", group: "models", zh: "免密钥联网服务", en: "Keyless web services", hint: "允许联网搜索和网页读取使用公共服务。", hintEn: "Allow search and page reading to use public services without a key." },
  { key: "mcp.builtinTransforms", group: "permissions", zh: "内置 MCP 转换", en: "Built-in MCP transforms", hint: "可用时使用内置工具替代 MCP 服务。", hintEn: "Use built-in tool implementations for supported servers." },
  { key: "mcp.evalNamespaces", group: "permissions", zh: "MCP Eval 命名空间", en: "MCP eval namespaces", hint: "将已连接服务器的工具提供给 JavaScript 和 Python Eval。", hintEn: "Expose connected server tools to JavaScript and Python eval." },
  { key: "task.agentPrewalkAuto", group: "tasks", zh: "子智能体自动 Prewalk 规则", en: "Automatic subagent Prewalk rules", hint: "未启用固定交接时，可用 Judge 按任务判断是否启动 Prewalk。按子智能体名称设置：on 使用 prewalk.autoTarget，off 禁用自动判断，或指定目标模型选择器。目标不可用或判断未通过时不交接。", hintEn: "Without a fixed handoff, Judge can decide whether to start Prewalk per assignment. Set on to use prewalk.autoTarget, off to disable automatic selection, or a target model selector by subagent name. An unavailable target or unsuccessful judgment leaves Prewalk off." },
  { key: "task.crossInstance", group: "tasks", zh: "同目录实例发现", en: "Discover peer instances", hint: "在 agent://peers 中显示同一项目的其他 OMP 实例。", hintEn: "Discover other OMP instances in this project through agent://peers." },
  { key: "task.enableLsp", group: "tasks", zh: "子代理编辑时格式化与诊断", en: "Format and diagnose subagent edits", hint: "子代理始终可用共享 LSP 工具。此项控制编辑后的自动操作。", hintEn: "Subagents share LSP tools. This setting controls automatic actions after edits." },
  { key: "mnemopi.recallRelevance", group: "context", zh: "记忆召回相关性", en: "Memory recall relevance", hint: "使用评判模型筛选自动召回的记忆。", hintEn: "Use the judge model to filter automatically recalled memories.", options: [["off","关闭","Off"],["auto","自动","Auto"],["on","开启","On"]] },
  { key: "mnemopi.embeddingQueryPrefix", group: "context", zh: "嵌入查询前缀", en: "Embedding query prefix", hint: "给检索查询附加模型需要的指令前缀。", hintEn: "Prefix retrieval queries with the instruction expected by your embedding model.", text: true },
  { key: "mnemopi.embeddingInputType", group: "context", zh: "发送嵌入输入类型", en: "Send embedding input type", hint: "在嵌入 API 请求中发送 input_type：召回查询用 query，存储记忆用 passage。", hintEn: "Send input_type with embedding API requests: query for recall, passage for stored memories." },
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
  { key: "models.noJudge", group: "auxiliary", zh: "Judge 只用当前服务商", en: "Keep Judge on the session provider",
    hint: "Judge 仅使用当前会话服务商的兼容模型；没有合适的候选时，Judge 可能不可用。",
    hintEn: "Judge uses only compatible models on the active session provider. Without an eligible model, Judge may be unavailable." },
  { key: "models.noSpotlight", group: "auxiliary", zh: "限制 Spotlight 远程评分", en: "Restrict Spotlight remote scoring",
    hint: "仅当会话使用 Stencil 且评分地址为内置端点时允许远程评分。实验仍可按无评分规则整理工具输出；独立的 omp find 不使用 Spotlight。",
    hintEn: "Allow remote scoring only for Stencil sessions using the built-in endpoint. The experiment can still shape tool output without scores; standalone omp find skips Spotlight." },
  { key: "models.offline", group: "auxiliary", zh: "模型请求限定当前服务商", en: "Keep model requests on the session provider",
    hint: "限制主对话重试和辅助请求（含听写）跨服务商，禁用服务端模型回退，并应用 Judge 和 Spotlight 的限制。不会断开网络。",
    hintEn: "Restrict main-chat retries and auxiliary requests, including dictation, to the active provider. Disables server-side model fallback and applies the Judge and Spotlight restrictions. Does not disconnect the network." },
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
    "en": "Spotlight scoring timeout (ms)",
    "hint": "单次评分请求的默认超时时间。工具输出整理超时后改用无评分规则；Find 文件名排序有独立超时，失败时回退到 Judge。",
    "hintEn": "Default deadline for a single scoring request. Output shaping uses unranked rules on timeout. Find filename ranking has its own deadline and falls back to Judge.",
    "min": 1,
    "max": 1000000,
    "step": 1
  },
  {
    "key": "spotlight.experiment.holdout",
    "group": "experimental",
    "zh": "Spotlight 对照比例",
    "en": "Spotlight holdout share",
    "hint": "符合条件的工具结果被抽入对照组的概率。对照组保留原始输出，并记录本来会裁剪的内容。",
    "hintEn": "Chance of assigning an eligible tool result to the control group. The model sees the original result; the trace records what would be trimmed.",
    "min": 0,
    "max": 1,
    "step": 0.05
  },
  {
    "key": "spotlight.experiment.scoreFree",
    "group": "experimental",
    "zh": "Spotlight 无评分比例",
    "en": "Spotlight score-free share",
    "hint": "未进入对照组的结果中，用无评分规则整理的比例。这些结果不会发送评分请求。",
    "hintEn": "Share of non-control results shaped using unranked rules. No scoring request is sent for these results.",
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
  { key: "gc.compress", group: "maintenance", zh: "omp gc 默认压缩闲置会话", en: "Compress idle sessions by default in omp gc", hint: "未显式选择阶段时，omp gc 会纳入 NTFS/APFS 透明压缩。会话仍可恢复和搜索；此项不会立即扫描，也不控制 Studio 的维护操作。", hintEn: "Include transparent NTFS/APFS compression when omp gc runs without explicit phases. Sessions remain resumable and searchable. This does not start a scan or control Studio’s maintenance actions." },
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
export const FEATURE_SETTINGS_BY_KEY: Readonly<Record<string, Definition>> = Object.fromEntries(FEATURE_SETTINGS_DEFINITIONS.map(definition => [definition.key, definition]));
