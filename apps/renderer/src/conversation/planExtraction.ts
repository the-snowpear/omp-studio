import { type AssistantSegment, type TimelineRow, type ToolView, jsonRecord, jsonString } from "./conversationViewModel";
import { type JsonValue } from "@omp-studio/client-contract";
import { toolKind, xdevEnvelope, xdevToolName } from "./tools/registry";
import { toolArguments, toolResultFields } from "./tools/envelope";

const PLAN_PROPOSE_PATH = /^xd:\/\/propose\/?$/i;

export function isPlanProposeTool(tool: ToolView): boolean {
  if (xdevToolName(tool) === "propose") {
    return jsonString(xdevEnvelope(tool)?.mode) !== "help";
  }
  const raw = tool.toolName.trim().toLowerCase();
  if (raw === "propose") return toolArguments(tool).mode !== "help";
  if (raw !== "write") return false;
  const fields = toolArguments(tool);
  const path =
    jsonString(fields.transportPath)
    ?? jsonString(fields.path)
    ?? jsonString(jsonRecord(tool.arguments)?.path)
    ?? jsonString(jsonRecord(tool.arguments)?.file_path);
  return path !== undefined && PLAN_PROPOSE_PATH.test(path.trim());
}

export type PlanProposal = {
  readonly title: string;
  readonly body?: string;
};

export type PlanDocument = {
  readonly title: string;
  readonly body: string;
};

export function isPlanArtifactPath(path: string): boolean {
  const normalized = path.trim().toLowerCase();
  return normalized.startsWith("local://") && normalized.endsWith("plan.md");
}

export function planProposalRawTitle(tool: ToolView): string | undefined {
  const fields = toolArguments(tool);
  const titled = jsonString(toolResultFields(tool).title ?? fields.title)?.trim();
  if (titled) return titled;
  const content = jsonString(fields.content)?.trim();
  if (!content || content === "?") return undefined;
  if (content.startsWith("{")) {
    try {
      const parsed = JSON.parse(content) as JsonValue;
      const fromJson = jsonString(jsonRecord(parsed)?.title)?.trim();
      if (fromJson) return fromJson;
    } catch {
      /* slug or markdown body */
    }
  }
  if (content.length < 120 && !content.includes("\n")) return content;
  return undefined;
}

function planProposalTitle(tool: ToolView): string {
  return planProposalRawTitle(tool) ?? "Plan";
}

export function planArtifactWriteContent(call: ToolView): string | undefined {
  if (toolKind(call) !== "write") return undefined;
  const fields = toolArguments(call);
  const path = jsonString(fields.path) ?? jsonString(jsonRecord(call.arguments)?.path) ?? "";
  if (!isPlanArtifactPath(path)) return undefined;
  const content = jsonString(fields.content) ?? jsonString(jsonRecord(call.arguments)?.content);
  return content !== undefined && content.length > 0 ? content : undefined;
}

/** A proposal may return just an acknowledgement. Only native planContent
 * can supersede the most recent write to the plan file. */
export function planProposedContent(tool: ToolView): string | undefined {
  return jsonString(toolResultFields(tool).planContent) || undefined;
}

/** Latest plan markdown + propose title from the transcript, for viewing after approval. */
export function collectLatestPlanDocument(rows: readonly TimelineRow[]): PlanDocument | undefined {
  let title = "";
  let body = "";
  for (const row of rows) {
    if (row.type !== "assistant") continue;
    for (const segment of row.segments) {
      if (segment.type !== "batch") continue;
      for (const call of segment.tools) {
        if (call.status === "failed" || call.status === "aborted" || call.status === "missing") continue;
        if (isPlanProposeTool(call)) {
          title = planProposalTitle(call);
          body = planProposedContent(call) ?? body;
          continue;
        }
        const written = planArtifactWriteContent(call);
        if (written !== undefined) body = written;
      }
    }
  }
  if (title.length === 0 && body.length === 0) return undefined;
  return { title: title || "Plan", body };
}

/** Last succeeded/in-flight `xd://propose` in the slice; failed/aborted calls do not count. */
export function collectPlanProposal(segments: readonly AssistantSegment[]): PlanProposal | undefined {
  let found: PlanProposal | undefined;
  let body = "";
  for (const segment of segments) {
    if (segment.type !== "batch") continue;
    for (const call of segment.tools) {
      if (call.status === "failed" || call.status === "aborted" || call.status === "missing") continue;
      const written = planArtifactWriteContent(call);
      if (written !== undefined) {
        body = written;
        continue;
      }
      if (!isPlanProposeTool(call)) continue;
      body = planProposedContent(call) ?? body;
      found = { title: planProposalTitle(call), ...(body && { body }) };
    }
  }
  return found;
}
