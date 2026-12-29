import { type IconName } from "../../icons";
import { type JsonValue } from "@omp-studio/client-contract";
import { type ToolStatus, type ToolView, jsonRecord, jsonString, toolSummaryOnly } from "../conversationViewModel";

export type ToolKind = string;

export type ThinkView = {
  readonly omittedFields?: readonly import("../../content/blockReader").OmittedField[];
  readonly key: string;
  readonly text: string;
  readonly titles?: true;
  readonly truncated?: boolean;
};

export const KIND_ICON: Record<string, IconName> = {
  find: "search", wait: "clock", process: "terminal", agent_message: "message", documentation: "book",
  think: "brain",
  read: "file",
  write: "file-plus",
  edit: "pencil",
  bash: "terminal",
  grep: "search",
  glob: "folder",
  ast_grep: "search",
  ast_edit: "pencil",
  ask: "message",
  askuser: "message",
  debug: "bug",
  eval: "flask",
  github: "commit",
  gitlab: "branch",
  lsp: "cpu",
  inspect_image: "image",
  browser: "globe",
  computer: "monitor",
  checkpoint: "commit",
  rewind: "rewind",
  security_scan: "shield",
  task: "bot",
  hub: "network",
  todo: "check",
  web_search: "globe",
  web: "globe",
  retain: "archive",
  recall: "search",
  reflect: "brain",
  memory_edit: "pencil",
  learn: "book",
  manage_skill: "sparkles",
  yield: "export",
  goal: "pin",
  generate_image: "image",
  tts: "pulse",
  vibe: "zap",
  mcp: "plug",
  report_issue: "bug",
  resolve: "check",
  propose: "file-code", config: "settings", reject: "x", context_notes: "file", new_context: "message",
};

export const KIND_LABEL: Record<string, string> = {
  find: "Find", wait: "Wait", process: "Process", agent_message: "Agent Message", documentation: "Documentation",
  think: "Think",
  read: "Read",
  write: "Write",
  edit: "Edit",
  bash: "Bash",
  grep: "Grep",
  glob: "Glob",
  ast_grep: "AST Grep",
  ast_edit: "AST Edit",
  ask: "Ask",
  askuser: "Ask",
  debug: "Debug",
  eval: "Eval",
  github: "GitHub",
  gitlab: "GitLab",
  lsp: "LSP",
  inspect_image: "Inspect",
  browser: "Browser",
  computer: "Computer",
  checkpoint: "Checkpoint",
  rewind: "Rewind",
  security_scan: "Security Scan",
  task: "Task",
  hub: "Hub",
  todo: "Todo",
  web_search: "Web Search",
  retain: "Retain",
  recall: "Recall",
  reflect: "Reflect",
  memory_edit: "Memory Edit",
  learn: "Learn",
  manage_skill: "Manage Skill",
  yield: "Submit Result",
  goal: "Goal",
  generate_image: "GenerateImage",
  tts: "Speech Generation",
  vibe: "Vibe",
  mcp: "MCP",
  report_issue: "Report Issue",
  resolve: "Resolve",
  propose: "Propose Plan", config: "Config", reject: "Reject", context_notes: "Context Notes", new_context: "New Context",
};

export const NAME_TO_KIND: Record<string, string> = {
  inspect: "inspect_image", powershell: "bash", search: "grep", websearch: "web_search",
  generateimage: "generate_image",
  "speech generation": "tts",
  vibe_spawn: "vibe", vibe_send: "vibe", vibe_wait: "vibe", vibe_kill: "vibe", vibe_list: "vibe",
  "submit result": "yield",
};

const PATH_KINDS = new Set(["read", "write", "edit", "inspect_image", "glob", "generate_image", "tts"]);

const STATUS_LABEL_PAIRS: Record<ToolStatus, readonly [string, string]> = {
  queued: ["等待", "Queued"],
  running: ["运行中", "Running"],
  succeeded: ["完成", "Done"],
  failed: ["失败", "Failed"],
  aborted: ["已中止", "Aborted"],
  missing: ["结果缺失", "Missing result"],
};

const MCP_NAME_PREFIX = "mcp__";

function isMcpToolName(name: string): boolean {
  return name.startsWith(MCP_NAME_PREFIX);
}

/** A server id may itself contain underscores. Without structured names the
 * unsplit identifier is the only unambiguous public label. */
function mcpNameBody(name: string): string {
  return name.slice(MCP_NAME_PREFIX.length);
}

export function xdevEnvelope(tool: ToolView): { readonly [key: string]: JsonValue } | undefined {
  return jsonRecord(jsonRecord(tool.result?.data)?.xdev);
}

export function xdevToolName(tool: ToolView): string | undefined {
  return jsonString(xdevEnvelope(tool)?.tool);
}

export function resolveToolKind(tool: ToolView): ToolKind {
  const xdev = xdevEnvelope(tool);
  const raw = (jsonString(xdev?.tool) ?? tool.toolName).trim().toLowerCase();
  if (raw === "read" || raw === "write") {
    const target = jsonString((jsonRecord(xdev?.args) ?? jsonRecord(tool.arguments))?.path) ?? "";
    if (/^mr:\/\//iu.test(target)) return "gitlab";
    if (/^cfg:\/\//iu.test(target)) return "config";
    if (/^proc:\/\//iu.test(target)) return "process";
    if (/^agent:\/\//iu.test(target)) return "agent_message";
    if (/^omp:\/\//iu.test(target)) return "documentation";
  }
  // Upstream mints MCP tool names as `mcp__<server>_<tool>`; the dot form only
  // appears in preview fixtures.
  if (isMcpToolName(raw) || raw.includes(".")) return "mcp";
  const key = raw.replace(/[\s-]+/g, "_");
  return NAME_TO_KIND[raw] ?? NAME_TO_KIND[key] ?? key;
}

export const toolKind = resolveToolKind;

/** Resolve the domain without importing any views into metadata consumers. */
export interface ToolAdapter<T> {
  readonly kinds: readonly string[];
  readonly body: T;
}

export function createToolRegistry<T>(entries: readonly ToolAdapter<T>[], fallback: T) {
  const adapters = new Map(entries.flatMap(({ kinds, body }) => kinds.map(kind => [kind, body] as const)));
  return (kind: string): T => adapters.get(kind) ?? fallback;
}

export function toolIcon(kind: ToolKind): IconName {
  return KIND_ICON[kind] ?? "wrench";
}

export function toolLabel(tool: ToolView): string {
  if (toolSummaryOnly(tool)) return tool.toolName;
  const kind = toolKind(tool);
  const fields = jsonRecord(xdevEnvelope(tool)?.inner) ?? jsonRecord(tool.result?.data) ?? {};
  const args = jsonRecord(tool.arguments);
  if (kind === "mcp") {
    const server = jsonString(fields.serverName);
    const name = jsonString(fields.mcpToolName);
    if (server || name) return `MCP · ${[server, name].filter(Boolean).join(".")}`;
    const xdevTool = xdevToolName(tool);
    if (xdevTool !== undefined && isMcpToolName(xdevTool)) return `MCP · ${mcpNameBody(xdevTool)}`;
    if (isMcpToolName(tool.toolName)) return `MCP · ${mcpNameBody(tool.toolName)}`;
    return tool.toolName || "MCP";
  }
  if ((xdevToolName(tool) ?? tool.toolName).toLowerCase() === "powershell") return "PowerShell";
  if (kind === "vibe") return xdevToolName(tool) ?? tool.toolName;
  if (kind === "think") return jsonString(fields.name ?? args?.name) || tool.toolName || "Think";
  return KIND_LABEL[kind] ?? tool.toolName;
}

export function isPathKind(kind: ToolKind): boolean {
  return PATH_KINDS.has(kind);
}

export function statusLabel(status: ToolStatus, zh = false): string {
  return STATUS_LABEL_PAIRS[status][zh ? 0 : 1];
}
