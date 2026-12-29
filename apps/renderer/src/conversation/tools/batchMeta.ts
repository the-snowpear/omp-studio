import { type ThinkView, toolKind } from "./registry";
import { type ToolView, jsonRecord, jsonString, toolSummaryOnly } from "../conversationViewModel";
import { askAnswer, askQuestionText, isAskPending } from "../askMeta";
import { editTargetSummary, fileBase, stripFileSelector } from "../filePathMeta";
import { isPlanProposeTool } from "../planExtraction";
import { summarizeChain } from "../programChain";
import { toolDiffStats } from "./extractChanges";
import { toolImages } from "../toolMedia";
import { BASH_DISPLAY_MAX_CHARS, BASH_DISPLAY_MAX_ROWS, bashTailSlice } from "../bashDisplay";
import { toolArguments, normalizeToolEnvelope } from "./envelope";

function bashProgramTitle(tool: ToolView): string | undefined {
  if (toolSummaryOnly(tool)) return undefined;
  const chain = normalizeToolEnvelope(tool).workTape?.programChain;
  return chain && chain.length > 1 ? summarizeChain(chain, 5, " · ") : undefined;
}

export function toolTarget(tool: ToolView, zh = false): string {
  const args = toolArguments(tool);
  const kind = toolKind(tool);
  if (kind === "edit") return editTargetSummary(tool)?.display ?? "";
  if (kind === "bash") return bashProgramTitle(tool) ?? jsonString(args?.command) ?? jsonString(args?.cmd) ?? "";
  if (kind === "find") return jsonString(args?.query) ?? jsonString(args?.pattern) ?? "";
  if (kind === "process" || kind === "agent_message" || kind === "documentation") return jsonString(args?.path) ?? jsonString(args?.target) ?? "";
  if (kind === "grep" || kind === "ast_grep" || kind === "glob") {
    // ast_grep names its pattern `pat`; glob carries its pattern inside `path`.
    return (
      jsonString(args?.pattern) ??
      jsonString(args?.pat) ??
      jsonString(args?.path) ??
      jsonString(args?.glob) ??
      ""
    );
  }
  if (kind === "web_search" || kind === "web") return jsonString(args?.query) ?? jsonString(args?.url) ?? "";
  if (kind === "ask" || kind === "askuser") {
    return askAnswer(tool) ?? jsonString(args?.prompt) ?? jsonString(args?.question) ?? askQuestionText(args) ?? "";
  }
  if (kind === "task") {
    const spawn = jsonRecord(args?.spawn) ?? args;
    const tasks = spawn?.tasks;
    const n = Array.isArray(tasks) ? tasks.length : Array.isArray(args?.agents) ? args.agents.length : 0;
    if (n) return zh ? `${n} 个子 Agent` : `${n} agents`;
    // Single spawn form is flat: `name` / `agent` / `task`.
    return jsonString(args?.goal) ?? jsonString(spawn?.name) ?? jsonString(spawn?.agent) ?? "";
  }
  if (kind === "lsp") return jsonString(args?.file) ?? jsonString(args?.path) ?? jsonString(args?.target) ?? "";
  if (kind === "tts") return jsonString(args?.path) ?? jsonString(args?.target) ?? jsonString(args?.output_path) ?? "";
  return (
    jsonString(args?.path) ??
    jsonString(args?.target) ??
    jsonString(args?.url) ??
    jsonString(args?.goal) ??
    jsonString(args?.prompt) ??
    ""
  );
}

export function chainItemDetail(tool: ToolView, zh = false): string {
  const kind = toolKind(tool);
  const { args, result: fields, restricted } = normalizeToolEnvelope(tool);
  if (restricted) return "";
  const target = jsonString(args.target ?? fields.target);
  if (kind === "think") {
    const dur = jsonString(fields.dur ?? args.dur);
    return jsonString(fields.preview ?? args.preview) ?? (dur ? (zh ? `思考了 ${dur}` : `Thought for ${dur}`) : "");
  }
  if (kind === "edit") {
    return editTargetSummary(tool)?.display ?? jsonString(fields.summary ?? args.summary) ?? jsonString(fields.i ?? args.i) ?? "";
  }
  if (kind === "bash") return bashProgramTitle(tool) ?? jsonString(fields.cmd ?? args.cmd) ?? jsonString(fields.command ?? args.command) ?? target ?? "";
  if (kind === "grep" || kind === "ast_grep" || kind === "glob") {
    return jsonString(fields.pattern ?? args.pattern) ?? jsonString(fields.pat ?? args.pat) ?? target ?? toolTarget(tool, zh);
  }
  if (kind === "web_search" || kind === "web") return jsonString(fields.query ?? args.query) ?? target ?? "";
  if (kind === "lsp") {
    const action = jsonString(fields.action ?? args.action);
    const subject = target ?? jsonString(fields.file ?? args.file) ?? jsonString(jsonRecord(fields.request)?.file);
    if (action && subject?.startsWith(`${action} · `)) return subject;
    return [action, subject].filter(Boolean).join(" · ");
  }
  if (kind === "browser") return [jsonString(fields.action ?? args.action), jsonString(fields.url ?? args.url) ?? target].filter(Boolean).join(" · ");
  if (kind === "github" || kind === "gitlab") return jsonString(fields.op ?? args.op) ?? target ?? "";
  if (kind === "eval") return jsonString(fields.language ?? fields.lang ?? args.language ?? args.lang) ?? target ?? "";
  if (kind === "todo") return jsonString(fields.op ?? args.op) ?? target ?? "";
  if (kind === "hub") return jsonString(fields.op ?? args.op) ?? target ?? jsonString(fields.hubKind ?? args.hubKind) ?? "";
  if (kind === "ask" || kind === "askuser") {
    return (
      askAnswer(tool) ??
      jsonString(fields.question ?? args.question) ??
      jsonString(fields.prompt ?? args.prompt) ??
      askQuestionText(jsonRecord(tool.arguments)) ??
      target ??
      ""
    );
  }
  if (kind === "goal") return jsonString(fields.op ?? args.op) ?? jsonString(fields.objective ?? args.objective) ?? target ?? "";
  if (kind === "vibe") return jsonString(args.session ?? args.name) ?? target
    ?? (Array.isArray(args.sessions) ? args.sessions.join(", ") : jsonString(fields.op ?? fields.vibeOp ?? args.vibeOp)) ?? "";
  if (kind === "mcp") {
    return jsonString(args.query) ?? jsonString(args.path) ?? target ?? "";
  }
  if (kind === "task") {
    const spawn = jsonRecord(args.spawn) ?? args;
    const list = [fields.results, fields.progress, spawn.tasks, args.agents].find((entry) => Array.isArray(entry));
    const n = Array.isArray(list) ? list.length : 0;
    return n > 1 ? (zh ? `${n} 个子 Agent` : `${n} agents`) : toolTarget(tool, zh);
  }
  if (kind === "debug") return jsonString(fields.action ?? args.action) ?? target ?? "";
  if (kind === "resolve" || kind === "reject") return jsonString(fields.action ?? args.action) ?? target ?? "";
  // The real target (path/command) beats a result-side summary; `summary` only
  // stands in when there is nothing addressable to show.
  return target ?? (toolTarget(tool, zh) || jsonString(fields.summary ?? args.summary) || jsonString(fields.query ?? args.query) || "");
}

export type BatchSummary = {
  readonly text: string; readonly add: number; readonly del: number;
  readonly failedCount: number; readonly lspErrorCount: number;
  readonly policyCount: number; readonly truncatedCount: number;
};

/** 卡片摘要只保留可读文字；下划线仅在词边界成对剥离，保留 snake_case 标识符。 */
export function stripMarkdownForSummary(text: string): string {
  return text
    .replace(/<!--\s*-->/g, "")
    .replace(/^(?:[ \t]*>[ \t]?)+/gm, "")
    .replace(/^[ \t]*(?:`{3,}|~{3,})[^\n]*/gm, "")
    .replace(/^[ \t]*#{1,6}[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/gm, "$1")
    .replace(/^[ \t]*(?:[-+*]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?/gm, "")
    .replace(/!?\[([^\]]*)\]\([^\n)]*\)/g, "$1")
    .replace(/`+/g, "")
    .replace(/(\*{1,3}|~~)(?=\S)(.+?)\1/g, "$2")
    .replace(/(^|[^\p{L}\p{N}_])(_{1,3})(?=\S)(.+?)\2(?![\p{L}\p{N}_])/gu, "$1$3")
    .replace(/\s+/g, " ")
    .trim();
}

export function thinkingPreview(text: string, titles?: boolean): string {
  if (!titles) return stripMarkdownForSummary(text);
  const lines = text.trimEnd();
  return lines.slice(lines.lastIndexOf("\n") + 1).trim();
}

// A completed sibling can occur in many summaries while the last tool streams.
const bashClipping = new WeakMap<ToolView, boolean>();
function bashClipped(tool: ToolView, output: string | undefined): boolean {
  if (!output || output.length < BASH_DISPLAY_MAX_ROWS) return false;
  if (output.length > BASH_DISPLAY_MAX_CHARS) return true;
  const previous = bashClipping.get(tool);
  if (previous !== undefined) return previous;
  const { truncated } = bashTailSlice(output);
  bashClipping.set(tool, truncated);
  return truncated;
}

export function batchSummary(thinking: readonly ThinkView[], tools: readonly ToolView[], zh = false): BatchSummary {
  const files = new Set<string>();
  let searches = 0;
  let commands = 0;
  let fetches = 0;
  let agents = 0;
  let asks = 0;
  let editing = "";
  let editingRun = false;
  let thinkDur = "";
  let askFirst = "";
  let add = 0;
  let del = 0;
  let images = 0;
  let failedCount = 0, lspErrorCount = 0, policyCount = 0, truncatedCount = 0;
  for (const tool of tools) {
    if (isAskPending(tool) || isPlanProposeTool(tool)) continue;
    images += toolImages(tool).count;
    const { kind, args, result: fields, decline, isError, outputMeta, textOutput } = normalizeToolEnvelope(tool);
    if (decline) policyCount++;
    else if (isError) failedCount++;
    const fileErrors = Array.isArray(fields.perFileResults) &&
      fields.perFileResults.some(file => jsonRecord(jsonRecord(file)?.diagnostics)?.errored === true);
    if (outputMeta?.diagnostics?.errored || fileErrors || (kind === "lsp" && fields.success === false)) lspErrorCount++;
    if (tool.truncated || tool.result?.truncated || tool.outputGap || tool.omittedFields?.length || tool.metadataTruncated ||
        outputMeta?.truncation || outputMeta?.columnTruncated || outputMeta?.outputIncomplete || outputMeta?.artifactError ||
        (kind === "bash" && bashClipped(tool, textOutput))) truncatedCount++;
    const path = jsonString(fields.resolvedPath ?? args.path ?? args.target);
    if (kind === "think") thinkDur = jsonString(fields.dur ?? args.dur) ?? thinkDur;
    if (kind === "read" || kind === "write" || kind === "edit") {
      const editSummary = kind === "edit" && !path ? editTargetSummary(tool) : undefined;
      if (path) files.add(stripFileSelector(path));
      else if (editSummary) {
        for (const editPath of editSummary.allPaths) files.add(stripFileSelector(editPath));
      }
      if (kind === "edit" || kind === "write") {
        const editTarget = path ?? editSummary?.primaryPath;
        if (editTarget) editing = stripFileSelector(editTarget);
        editingRun = tool.status === "running" || tool.status === "queued";
      }
    }
    if (kind === "grep" || kind === "ast_grep" || kind === "glob") searches += 1;
    if (kind === "bash") commands += 1;
    if (kind === "web" || kind === "web_search" || kind === "mcp" || kind === "browser" || kind === "github" || kind === "gitlab") fetches += 1;
    if (kind === "task") {
      const list = [fields.results, fields.progress, fields.agents, args.agents, jsonRecord(args.spawn)?.tasks, args.tasks].find(Array.isArray);
      if (Array.isArray(list)) agents += list.length;
    }
    if (kind === "ask" || kind === "askuser") {
      const answer = askAnswer(tool);
      if (answer) {
        asks += 1;
        if (!askFirst) askFirst = answer;
      }
    }
    const diff = toolDiffStats(tool);
    add += diff.add;
    del += diff.del;
  }
  const parts: string[] = [];
  if (editing) {
    const verb = editingRun
      ? (zh ? "正在编辑 " : "Editing ")
      : (zh ? "编辑 " : "Edited ");
    parts.push(`${verb}${fileBase(editing)}`);
  }
  if (files.size) {
    parts.push(zh ? `阅读 ${files.size} 个文件` : `Read ${files.size} ${files.size === 1 ? "file" : "files"}`);
  }
  if (images) {
    parts.push(zh ? `查看 ${images} 张图片` : `Viewed ${images} ${images === 1 ? "image" : "images"}`);
  }
  if (searches) {
    parts.push(zh ? `搜索 ${searches} 次` : `${searches} ${searches === 1 ? "search" : "searches"}`);
  }
  if (commands) {
    parts.push(zh ? `运行 ${commands} 条命令` : `Ran ${commands} ${commands === 1 ? "command" : "commands"}`);
  }
  if (fetches) {
    parts.push(zh ? `请求 ${fetches} 次` : `${fetches} ${fetches === 1 ? "request" : "requests"}`);
  }
  if (agents) {
    parts.push(zh ? `${agents} 个子 Agent` : `${agents} ${agents === 1 ? "subagent" : "subagents"}`);
  }
  if (asks === 1 && askFirst && parts.length === 0) parts.push(`${zh ? "提问" : "Ask"} · ${askFirst}`);
  else if (asks) {
    parts.push(zh ? `回答 ${asks} 次` : `${asks} ${asks === 1 ? "answer" : "answers"}`);
  }
  if (parts.length === 0 && thinkDur) {
    parts.push(zh ? `思考了 ${thinkDur}` : `Thought for ${thinkDur}`);
  }
  if (parts.length === 0 && thinking.length > 0) {
    const latest = thinking[thinking.length - 1]!;
    const block = latest.titles ? latest : thinking[0]!;
    const preview = thinkingPreview(block.text, block.titles);
    parts.push(
      preview
        ? (zh ? `思考 · ${preview.slice(0, 36)}${preview.length > 36 ? "…" : ""}` : `Thinking · ${preview.slice(0, 36)}${preview.length > 36 ? "…" : ""}`)
        : (zh ? "思考" : "Thinking"),
    );
  }
  if (parts.length === 0) parts.push(zh ? "工具调用" : "Tool calls");
  return { text: parts.join(" · "), add, del, failedCount, lspErrorCount, policyCount, truncatedCount };
}
