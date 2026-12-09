import { GUI_SETTING_DEFINITIONS, type GuiSettingKey } from "@omp-studio/studio-protocol";
import { FEATURE_SETTINGS_BY_KEY } from "./featureDefinitions";
import { registryOptionLabel } from "./optionLabels";
import { RUNTIME_SETTING_LOCALES } from "./runtimeSettingLocales";
import type { SettingsRegistryItem } from "@omp-studio/studio-protocol";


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
  "input.confirmClear": { zh: "清空前确认", en: "Confirm before clearing", descriptionZh: "清空输入框草稿前要求确认。选中文字时仍执行复制。", descriptionEn: "Ask before clearing the input draft. Selected text still copies." },
  "input.confirmExit": { zh: "退出前确认", en: "Confirm before exiting", descriptionZh: "真正退出应用前要求确认。关闭到托盘不受影响。", descriptionEn: "Ask before quitting the application. Hiding to the tray keeps it running." },
  "input.confirmInterrupt": { zh: "中断前确认", en: "Confirm before interrupting", descriptionZh: "按 Esc 中断主代理任务前要求确认。停止按钮立即执行。", descriptionEn: "Ask before Esc interrupts the main agent. The stop button acts immediately." },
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
  "hindsight.mentalModelMaxTokens": { zh: "Hindsight 内置心智模型生成预算", en: "Hindsight built-in mental model generation budget", descriptionZh: "创建缺失的内置心智模型时传给 Hindsight 服务的生成 token 上限。不改变已有模型，也不限制注入指令的文本长度。", descriptionEn: "Generation token budget sent to Hindsight when creating missing built-in mental models. Does not change existing models or limit the text injected into instructions." },
  "tier.devin": { zh: "Devin 服务档位", en: "Devin service tier", descriptionZh: "指定 Devin 任务的服务档位。", descriptionEn: "Choose the service tier for Devin tasks." },
  "act.enabled": { zh: "启用 Act 工具", en: "Enable Act tool", descriptionZh: "允许 Agent 使用 Act 操作。", descriptionEn: "Allow the agent to use the Act operation." },
  "task.maxEffortByModel": { zh: "按模型降低子任务推理上限", en: "Lower task effort caps by model", descriptionZh: "为使用单次 effort 或单次模型选择的子任务进一步降低 task.maxEffort。按 provider/id 匹配不区分大小写的子串，最长匹配优先。", descriptionEn: "Further lower task.maxEffort for spawns with a per-call effort or model. The longest case-insensitive substring match against provider/id wins." },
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


export function localizeRegistryItem(item: SettingsRegistryItem, language: "zh" | "en"): { label: string; description: string; options: Readonly<Record<string, readonly [string, string]>> | undefined } {
  const legacy = FEATURE_SETTINGS_BY_KEY[item.id];
  const gui = GUI_SETTING_DEFINITIONS[item.id as GuiSettingKey];
  const copy: RegistryLocaleCopy | undefined = SETTINGS_REGISTRY_LOCALES[item.id] ?? (legacy ? {
    zh: legacy.zh, en: legacy.en, descriptionZh: legacy.hint, descriptionEn: legacy.hintEn,
    ...(legacy.options ? { options: Object.fromEntries(legacy.options.map(([value, zh, en]) => [value, [zh, en] as const])) } : {}),
  } : gui ? {
    zh: gui.zh, en: gui.en,
    descriptionZh: "note" in gui ? gui.note : `配置${gui.zh}。`,
    descriptionEn: "noteEn" in gui ? gui.noteEn : `Configure ${gui.en.toLowerCase()}.`,
  } : RUNTIME_SETTING_LOCALES[item.id]);
  const options = copy?.options ?? Object.fromEntries((item.options ?? []).map(option => [option.value, [registryOptionLabel(option.value, "zh", option.label, item.id), registryOptionLabel(option.value, "en", option.label, item.id)] as const]));
  return copy
    ? { label: copy[language], description: language === "zh" ? copy.descriptionZh : copy.descriptionEn, options }
    : { label: item.label, description: item.description, options };
}
