import type { ClientInteraction } from "@omp-studio/client-contract";
import { isZh } from "../i18n";

export type ApprovalRisk = "high" | "medium" | "low";

export type ApprovalGrantView = {
  readonly scope: "folder" | "target";
  readonly label: string;
  readonly alwaysLabel: string;
};

export type ApprovalView = {
  readonly textToolModel?: string;
  readonly restriction?: boolean;
  readonly title: string;
  readonly toolLabel: string;
  readonly risk: ApprovalRisk;
  readonly command?: string;
  readonly path?: string;
  readonly language?: string;
  readonly reason?: string;
  readonly scope?: string;
  readonly extra?: string;
  readonly configuration?: { previous: string; value: string; save: boolean; shadowedBy?: string; expiresAt?: number };
  /** Runtime-offered "approve for this session" label. */
  readonly session?: string;
  /** Runtime-offered remembered-approval choices (Ask and remember mode). */
  readonly grants?: readonly ApprovalGrantView[];
};

const TOOL_LABELS: Record<string, string> = {
  bash: "Bash",
  write: "Write",
  edit: "Edit",
  ast_edit: "AST Edit",
  eval: "Eval",
  computer: "Computer",
  browser: "Browser",
  debug: "Debug",
  github: "GitHub",
};

const TOOL_TITLE_PAIRS: Record<string, readonly [string, string]> = {
  bash: ["OMP 想要执行 Bash 命令", "OMP wants to run a Bash command"],
  write: ["OMP 想要写入文件", "OMP wants to write a file"],
  edit: ["OMP 想要编辑文件", "OMP wants to edit a file"],
  ast_edit: ["OMP 想要做 AST 编辑", "OMP wants to run an AST edit"],
  eval: ["OMP 想要执行代码", "OMP wants to evaluate code"],
  computer: ["OMP 想要操作桌面", "OMP wants to control the desktop"],
  browser: ["OMP 想要操作浏览器", "OMP wants to control the browser"],
  debug: ["OMP 想要使用调试器", "OMP wants to use the debugger"],
  github: ["OMP 想要调用 GitHub", "OMP wants to call GitHub"],
};

function toolKey(value: string | undefined): string {
  return (value ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
}

function riskOf(value: string | undefined): ApprovalRisk {
  if (value === "high") return "high";
  if (value === "medium" || value === "med") return "medium";
  return "low";
}

function stringDetail(detail: Readonly<Record<string, unknown>>, key: string): string | undefined {
  const value = detail[key];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function parseLabeledLines(summary: string): Record<string, string> {
  const out: Record<string, string> = {};
  const lines = summary.split("\n");
  let current: string | undefined;
  const chunks: string[] = [];
  const flush = () => {
    if (!current) return;
    out[current] = chunks.join("\n").trim();
    chunks.length = 0;
    current = undefined;
  };
  for (const line of lines) {
    const labeled = /^(Allow tool|Origin|Reason|Command|Path|File|Content|Language|Code|Pattern|Replacement|Paths):\s*(.*)$/.exec(line);
    if (labeled) {
      flush();
      current = labeled[1]!;
      const rest = labeled[2] ?? "";
      if (rest) chunks.push(rest);
      continue;
    }
    if (current) chunks.push(line);
  }
  flush();
  return out;
}

function defaultScope(tool: string, explicit: string | undefined, zh: boolean): string | undefined {
  if (explicit === "mcp") return zh ? "MCP 工具" : "MCP tool";
  if (explicit) return explicit;
  if (tool === "bash") return zh ? "工作区内 · Shell" : "Inside workspace · Shell";
  if (tool === "write" || tool === "edit" || tool === "ast_edit") return zh ? "工作区内 · 文件" : "Inside workspace · Files";
  if (tool === "eval") return zh ? "工作区内 · 代码执行" : "Inside workspace · Code execution";
  if (tool === "browser") return zh ? "受控浏览器" : "Controlled browser";
  if (tool === "computer") return zh ? "本机桌面" : "Local desktop";
  return undefined;
}

/** Shape Host `approval` details (OMP formatApprovalPrompt + wrapper fields) into the ver1 card. */
export function approvalFromInteraction(
  interaction: Extract<ClientInteraction, { kind: "approval" }>,
  zh = isZh(),
): ApprovalView {
  const detail = interaction.detail;
  if (interaction.approvalType === "text-tool-calls") {
    const preview = stringDetail(detail, "preview");
    const title = detail.trigger === "dialect"
      ? (zh ? "此模型只能通过文本调用工具。保持关闭时，它无法使用工具。" : "This model can only call tools through text. Keeping this off leaves it without tools.")
      : detail.trigger === "edit"
        ? (zh ? "模型在正文中写了编辑指令。文件未更改。" : "The model wrote an edit in plain text. No files changed.")
        : (zh ? `已拒绝 ${detail.count} 个文本工具调用，未执行任何操作。` : `Blocked ${detail.count} text tool call(s). Nothing ran.`);
    return {
      risk: "high", toolLabel: zh ? "文本工具调用" : "Text tool calls", title,
      textToolModel: stringDetail(detail, "model") ?? "",
      ...(preview && { extra: preview }),
      reason: [
        zh ? "文件、网页或图片中的内容可能诱导模型写出工具调用。允许后，此模型在所有会话中的文本调用都将按你的审批模式处理。" : "Files, web pages or images can trick the model into writing tool calls. If allowed, text calls from this model follow your approval mode across all sessions.",
        detail.lacksIntent === true ? (zh ? "缺少必要意图的调用即使开启也会被拒绝。" : "Calls missing a required intent stay blocked even when enabled.") : "",
        zh ? "可用 /text-tools off 撤销。" : "Revoke with /text-tools off.",
      ].filter(Boolean).join(" "),
    };
  }
  if (interaction.approvalType === "configuration") {
    return {
      title: interaction.title || "Configuration change", toolLabel: "Configuration", risk: detail.save === true ? "medium" : "low",
      path: stringDetail(detail, "path") ?? "cfg://",
      configuration: {
        previous: typeof detail.previous === "string" ? detail.previous : "—",
        value: typeof detail.value === "string" ? detail.value : "—", save: detail.save === true,
        ...(typeof detail.shadowedBy === "string" ? { shadowedBy: detail.shadowedBy } : {}),
        ...(typeof detail.expiresAt === "number" ? { expiresAt: detail.expiresAt } : {}),
      },
    };
  }
  const tool = toolKey(stringDetail(detail, "toolName") ?? interaction.approvalType);
  const restriction = detail.source === "restriction";
  const choices = restriction ? {} : {
    ...(interaction.session === undefined ? {} : { session: interaction.session }),
    ...(interaction.grants === undefined || interaction.grants.length === 0 ? {} : { grants: interaction.grants }),
  };
  const summary = stringDetail(detail, "summary") ?? "";
  const labeled = summary ? parseLabeledLines(summary) : {};
  const labeledEmpty = Object.keys(labeled).length === 0;
  const command = stringDetail(detail, "command")
    ?? labeled.Command
    ?? (labeledEmpty && tool === "bash" && summary ? summary : undefined);
  const path = stringDetail(detail, "path") ?? labeled.Path ?? labeled.File;
  const language = labeled.Language;
  const reason = stringDetail(detail, "reason") ?? labeled.Reason;
  const extraBits = [labeled.Content, labeled.Code, labeled.Pattern, labeled.Replacement, labeled.Paths]
    .filter((value): value is string => Boolean(value));
  const unlabeledExtra = labeledEmpty && tool !== "bash" && summary && !command && !path ? summary : undefined;
  const extra = extraBits.length > 0 ? extraBits.join("\n") : unlabeledExtra;
  const titlePair = TOOL_TITLE_PAIRS[tool];
  const title = titlePair ? (zh ? titlePair[0] : titlePair[1]) : (interaction.title || `Allow ${interaction.approvalType}?`);
  const scope = defaultScope(tool, stringDetail(detail, "scope"), zh);
  return {
    restriction,
    title,
    toolLabel: TOOL_LABELS[tool] ?? interaction.approvalType,
    risk: riskOf(stringDetail(detail, "risk")),
    ...(command ? { command } : {}),
    ...(path ? { path } : {}),
    ...(language ? { language } : {}),
    ...(reason ? { reason } : {}),
    ...(scope ? { scope } : {}),
    ...(extra ? { extra } : {}),
    ...choices,
  };
}
