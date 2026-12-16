import { toolArguments, toolResultFields } from "./tools/envelope";
import { type JsonValue } from "@omp-studio/client-contract";
import { type ToolView, jsonRecord, jsonString, toolSummaryOnly } from "./conversationViewModel";
import { jsonNumber, jsonStringArray } from "./tools/values";
import { toolKind } from "./tools/registry";

export type SubagentView = {
  readonly name: string;
  readonly status: string;
  readonly toolCallId: string;
  readonly itemId?: string;
  readonly agentId?: string;
  readonly task?: string;
  readonly activity?: string;
  readonly currentTool?: string;
  readonly latestActivity?: string;
  readonly dur?: string;
  readonly tokens?: string;
  readonly tools?: string | number;
  readonly requests?: string | number;
  readonly files?: string | number;
  readonly cost?: string;
};

export type SubagentHubTarget = {
  readonly agentId: string;
  readonly displayName?: string;
  readonly resolvedModel?: string;
  /** Present only when opened from an actual delegation, never fabricated by a roster. */
  readonly toolCallId?: string;
  readonly itemId?: string;
  readonly parentSessionId?: string;
  readonly task?: string;
  readonly tokens?: string;
  readonly tools?: string | number;
  readonly requests?: string | number;
  readonly files?: string | number;
  readonly cost?: string;
};

/**
 * Registry identities from Runtime `AgentOutputManager`: the task label
 * (`deps`, `Anna-2`) or a nested child (`Anna.Bob`). Preview/Hub fixtures also
 * use `agent-<ulid>`. `Main` is the parent session, not a child card.
 * A display-only `name` without an `id`/`agentId` field is not an identity.
 */
export function isRealSubagentId(value: string): boolean {
  if (value.length === 0 || value.length > 512) return false;
  if (/^main$/i.test(value)) return false;
  return /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(value);
}

export function resolveSubagentHubTarget(agent: SubagentView): SubagentHubTarget | undefined {
  if (agent.agentId === undefined || !isRealSubagentId(agent.agentId)) return undefined;
  return {
    agentId: agent.agentId,
    displayName: agent.name,
    toolCallId: agent.toolCallId,
    ...(agent.itemId && { itemId: agent.itemId }),
    ...(agent.task === undefined ? {} : { task: agent.task }),
    ...(agent.tokens === undefined ? {} : { tokens: agent.tokens }),
    ...(agent.tools === undefined ? {} : { tools: agent.tools }),
    ...(agent.requests === undefined ? {} : { requests: agent.requests }),
    ...(agent.files === undefined ? {} : { files: agent.files }),
    ...(agent.cost === undefined ? {} : { cost: agent.cost }),
  };
}

export function subagentCardKey(agent: SubagentView): string {
  return JSON.stringify([agent.itemId, agent.toolCallId, agent.agentId ?? agent.name]);
}

function metricValue(value: JsonValue | undefined): string | number | undefined {
  const text = jsonString(value);
  if (text !== undefined) return text;
  return jsonNumber(value);
}

function taskTextForName(args: { readonly [key: string]: JsonValue } | undefined, name: string): string | undefined {
  if (!args) return undefined;
  const spawn = jsonRecord(args.spawn) ?? args;
  const tasks = spawn.tasks;
  if (Array.isArray(tasks)) {
    for (const entry of tasks) {
      const record = jsonRecord(entry);
      if (jsonString(record?.name) === name) return jsonString(record?.task);
    }
  }
  return jsonString(spawn.task);
}

export function subagentStatus(record: ReturnType<typeof jsonRecord>): string {
  const exitCode = jsonNumber(record?.exitCode);
  return jsonString(record?.status) ?? (record?.aborted === true ? "aborted"
    : record?.error || (exitCode !== undefined && exitCode !== 0) ? "failed" : "done");
}

export function collectAgents(tools: readonly ToolView[]): SubagentView[] {
  const out: SubagentView[] = [];
  for (const tool of tools) {
    if (toolKind(tool) !== "task" || toolSummaryOnly(tool)) continue;
    const args = toolArguments(tool);
    const fields = tool.result ? toolResultFields(tool) : args;
    // `progress` is the live view; `results` is what a finished spawn reports.
    const agents = tool.status !== "running" && Array.isArray(fields.results) ? fields.results
      : Array.isArray(fields.progress) ? fields.progress : fields.results ?? fields.agents ?? args.agents;
    if (!Array.isArray(agents)) {
      const spawn = jsonRecord(args.spawn) ?? args;
      if (!Object.keys(spawn).length) continue;
      const pending = Array.isArray(spawn.tasks) ? spawn.tasks : [spawn];
      for (let index = 0; index < pending.length; index += 1) {
        const record = jsonRecord(pending[index]);
        if (record === undefined) continue;
        const task = jsonString(record.task);
        const agent = jsonString(record.agent) ?? jsonString(spawn.agent);
        const explicitName = jsonString(record.name);
        const baseName = explicitName ?? agent ?? "Agent";
        const name = explicitName === undefined && pending.length > 1 ? `${baseName} ${index + 1}` : baseName;
        out.push({
          name,
          status: tool.status === "failed" || tool.status === "aborted" ? tool.status : tool.status === "succeeded" ? "done" : "starting",
          toolCallId: tool.toolCallId,
          ...(tool.itemId && { itemId: tool.itemId }),
          ...(task === undefined ? {} : { task }),
        });
      }
      continue;
    }
    for (const entry of agents) {
      const record = jsonRecord(entry);
      const rawId = jsonString(record?.agentId) ?? jsonString(record?.id);
      const name = jsonString(record?.name) ?? rawId ?? jsonString(record?.agent);
      if (!name) continue;
      const agentId = rawId !== undefined && isRealSubagentId(rawId) ? rawId : undefined;
      const task = jsonString(record?.task) ?? jsonString(record?.assignment) ?? taskTextForName(args, name);
      const status = subagentStatus(record);
      // 异步派发时 runtime 立刻把一份 progress 快照写进工具结果，那时每个 Agent 都还是
      // `pending`，token/请求/时长全是占位 0。把它们当统计渲染出来就成了「0 tok  req 0」，
      // 所以未起跑的行一律不带度量。
      const measured = status !== "pending";
      const durationMs = measured ? jsonNumber(record?.durationMs) : undefined;
      const dur = (measured ? jsonString(record?.dur) : undefined)
        ?? (durationMs === undefined ? undefined : `${(durationMs / 1000).toFixed(1)}s`);
      const rawTokens = measured ? jsonString(record?.tokens) : undefined;
      const tokens = rawTokens === "[redacted]"
        ? undefined
        : rawTokens ?? (!measured || jsonNumber(record?.tokens) === undefined ? undefined : String(jsonNumber(record?.tokens)));
      // 运行中的 progress 行用 `toolCount`，落盘的 results 行用 `tools`。
      const toolsCount = measured ? metricValue(record?.tools) ?? metricValue(record?.toolCount) : undefined;
      const requests = measured ? metricValue(record?.requests) : undefined;
      const files = measured ? metricValue(record?.files) : undefined;
      const rawCost = measured ? jsonString(record?.cost) : undefined;
      const cost = rawCost === "[redacted]" ? undefined : rawCost;
      const activity = jsonString(record?.activity);
      const currentTool = jsonString(record?.currentTool) ?? jsonString(jsonRecord(record?.currentTool)?.name);
      const currentDetail = jsonString(record?.currentToolIntent) ?? jsonString(record?.currentToolArgs);
      const latestActivity = currentTool
        ? [currentTool, currentDetail].filter(Boolean).join(" · ")
        : jsonString(record?.lastIntent) ?? jsonString(record?.lastTool) ?? jsonString(record?.summary);
      out.push({
        name,
        status,
        toolCallId: tool.toolCallId,
        ...(tool.itemId && { itemId: tool.itemId }),
        ...(agentId === undefined ? {} : { agentId }),
        ...(task === undefined ? {} : { task }),
        ...(activity === undefined ? {} : { activity }),
        ...(currentTool === undefined ? {} : { currentTool }),
        ...(latestActivity === undefined ? {} : { latestActivity }),
        ...(dur === undefined ? {} : { dur }),
        ...(tokens === undefined ? {} : { tokens }),
        ...(toolsCount === undefined ? {} : { tools: toolsCount }),
        ...(requests === undefined ? {} : { requests }),
        ...(files === undefined ? {} : { files }),
        ...(cost === undefined ? {} : { cost }),
      });
    }
  }
  return out;
}

export function parseTaskBrief(args: { readonly [key: string]: JsonValue } | undefined): { goal: string; constraints: string[] } {
  if (!args) return { goal: "", constraints: [] };
  // Upstream has no `spawn` wrapper: the batch form is `{ context, tasks[] }`
  // and the single form is flat `{ agent, task }`.
  const spawn = jsonRecord(args.spawn) ?? args;
  const goal = jsonString(spawn.goal) ?? jsonString(args.goal) ?? jsonString(spawn.task);
  const constraints = jsonStringArray(spawn.constraints) ?? jsonStringArray(args.constraints);
  if (goal || (constraints && constraints.length)) {
    return { goal: goal ?? "", constraints: constraints ?? [] };
  }
  const ctx = jsonString(spawn.context);
  if (!ctx?.trim()) return { goal: "", constraints: [] };
  const goalLines: string[] = [];
  const constraintLines: string[] = [];
  let mode = "";
  for (const line of ctx.split("\n")) {
    const heading = line.trim();
    if (/^#+\s*goal\b/i.test(heading)) {
      mode = "goal";
      continue;
    }
    if (/^#+\s*constraints\b/i.test(heading)) {
      mode = "constraints";
      continue;
    }
    if (/^#+\s+/.test(heading)) {
      mode = "";
      continue;
    }
    if (!heading) continue;
    if (mode === "goal") goalLines.push(heading.replace(/^[-*]\s+/, ""));
    else if (mode === "constraints") constraintLines.push(heading.replace(/^[-*]\s+/, ""));
  }
  if (!goalLines.length && !constraintLines.length) return { goal: ctx.trim(), constraints: [] };
  return { goal: goalLines.join("\n"), constraints: constraintLines };
}

export function taskJobs(args: { readonly [key: string]: JsonValue } | undefined): Array<{ name: string; agent?: string }> {
  if (!args) return [];
  const spawn = jsonRecord(args.spawn) ?? args;
  const tasks = spawn.tasks;
  if (!Array.isArray(tasks)) return [];
  const jobs: Array<{ name: string; agent?: string }> = [];
  for (const entry of tasks) {
    const record = jsonRecord(entry);
    const name = jsonString(record?.name);
    if (!name) continue;
    const agent = jsonString(record?.agent) ?? jsonString(spawn.agent);
    jobs.push(agent ? { name, agent } : { name });
  }
  return jobs;
}

export function saPill(agent: SubagentView | string, zh = false): { cls: string; label: string } {
  const status = typeof agent === "string" ? agent : agent.status;
  const activity = typeof agent === "string" ? undefined : agent.activity;
  const currentTool = typeof agent === "string" ? undefined : agent.currentTool;
  if (status === "running") {
    if (activity === "tool" || currentTool) {
      const label = zh ? "正在使用工具" : "Running Tool";
      return { cls: "tool", label: currentTool ? `${label} · ${currentTool}` : label };
    }
    return activity === "thinking" ? { cls: "thinking", label: zh ? "思考中" : "Thinking" } : { cls: "tool", label: zh ? "运行中" : "Running" };
  }
  if (status === "starting" || status === "reviving") return { cls: "thinking", label: zh ? "正在启动" : "Starting" };
  if (status === "waiting") return { cls: "waiting", label: zh ? "等待用户" : "Waiting for User" };
  if (status === "error" || status === "failed") return { cls: "aborted", label: zh ? "失败" : "Failed" };
  if (status === "aborted") return { cls: "aborted", label: zh ? "已中止" : "Aborted" };
  if (status === "done" || status === "succeeded" || status === "completed" || status === "released") {
    return { cls: "idle", label: zh ? "已完成" : "Done" };
  }
  if (status === "idle") return { cls: "idle", label: zh ? "空闲" : "Idle" };
  if (status === "parked") return { cls: "parked", label: zh ? "已挂起" : "Parked" };
  if (status === "pending") return { cls: "parked", label: zh ? "等待中" : "Pending" };
  return { cls: "parked", label: status };
}
