import { isPlanToolName, projectToolPlan, type ToolPlan } from "@omp-studio/studio-protocol";
import type { OmittedField } from "../content/blockReader";
import { type AssistantSegment, type TimelineRow, type ToolView, jsonRecord, jsonString, toolSummaryOnly } from "./conversationViewModel";

export { isPlanArtifactPath } from "@omp-studio/studio-protocol";

export type PlanProposal = { readonly title: string; readonly body?: string };
export type PlanDocument = { readonly title: string; readonly body: string };

export type DeferredPlanBody = {
  readonly target: OmittedField;
  readonly toolName: string;
  readonly kind: "proposal" | "draft";
};

export type PlanBody = string | DeferredPlanBody;

/** Rendering and click routing must agree before a card can use a live review handle. */
export function matchesPlanReview(
  latest: boolean, path: string | undefined, title: string, reference?: string, reviewTitle?: string,
) {
  if (!latest) return false;
  return path && reference ? path === reference : !reviewTitle || title === reviewTitle;
}

/** A frame preview can end in the middle of either the plan or its JSON
 * envelope. Only a complete public field may supply markdown. */
function planFacts(tool: ToolView): ToolPlan<PlanBody> | undefined {
  if (!isPlanToolName(tool.toolName) || toolSummaryOnly(tool)) return;
  const data = tool.result?.data;
  const omitted = tool.omittedFields;
  const field = omitted?.find(entry => entry.location.part === "data");
  const args = omitted?.find(entry => entry.location.part === "arguments");
  const deferred = (target: OmittedField | undefined, kind: DeferredPlanBody["kind"]): DeferredPlanBody | undefined =>
    target?.omission?.state === "deferred" ? { target, toolName: tool.toolName, kind } : undefined;
  const summary = field && jsonRecord(jsonRecord(data)?.planSummary);
  if (summary) {
    return {
      ...(summary.proposed === true && { proposal: {
        title: jsonString(summary.title), planFilePath: jsonString(summary.planFilePath),
        body: summary.hasPlanContent === true ? deferred(field, "proposal") : undefined,
      } }),
      ...(summary.hasDraft === true && { draft: deferred(field, "draft"), draftPath: jsonString(summary.draftPath) }),
    };
  }
  const plan = projectToolPlan(tool.toolName, data, tool.arguments);
  if (!plan) return;
  // Older native proposals may lack the protected summary. A partial body
  // is never preferred to the field that it came from.
  if (plan.proposal && field) {
    return { proposal: { ...plan.proposal, body: deferred(field, "proposal") } };
  }
  if (plan.draft !== undefined && args) return { ...plan, draft: deferred(args, "draft") };
  return plan;
}

export function planBodyFromField(source: DeferredPlanBody, value: unknown): string | undefined {
  const args = source.target.location.part === "arguments";
  const name = source.kind === "proposal" && source.toolName === "write" ? "propose" : source.toolName;
  const plan = projectToolPlan(name, args ? undefined : value, args ? value : undefined);
  return source.kind === "proposal" ? plan?.proposal?.body : plan?.draft;
}

export function isPlanProposeTool(tool: ToolView): boolean {
  return !!planFacts(tool)?.proposal;
}

export function planProposalRawTitle(tool: ToolView): string | undefined {
  return planFacts(tool)?.proposal?.title;
}

export function planProposedContent(tool: ToolView): string | undefined {
  const body = planFacts(tool)?.proposal?.body;
  return typeof body === "string" ? body : undefined;
}

export function planArtifactWriteContent(tool: ToolView): string | undefined {
  const draft = planFacts(tool)?.draft;
  return typeof draft === "string" && draft ? draft : undefined;
}

export type PlanSource = { readonly planFilePath?: string | undefined; readonly body?: PlanBody | undefined };

/** Advance the draft only in execution order. An acknowledgement has no
 * markdown of its own and inherits the previous body, including a deferred one. */
export function* planSteps(segments: readonly AssistantSegment[], previous?: PlanSource) {
  for (const segment of segments) {
    if (segment.type !== "batch") continue;
    for (const call of segment.tools) {
      if (call.status === "failed" || call.status === "aborted" || call.status === "missing") continue;
      const plan = planFacts(call);
      if (plan?.proposal) {
        const planFilePath = plan.proposal.planFilePath ?? previous?.planFilePath;
        const body = plan.proposal.body ?? (previous?.planFilePath === planFilePath ? previous?.body : undefined);
        previous = { planFilePath, body };
        yield { call, proposal: true, title: plan.proposal.title, ...previous };
      }
      if (plan?.draft) {
        previous = { planFilePath: plan.draftPath, body: plan.draft };
        yield { call, proposal: false, title: undefined, ...previous };
      }
    }
  }
}

export function collectLatestPlanDocument(rows: readonly TimelineRow[]): PlanDocument | undefined {
  let title: string | undefined, source: PlanSource | undefined;
  for (const row of rows) {
    if (row.type !== "assistant") continue;
    for (const step of planSteps(row.segments, source)) {
      if (step.proposal) title = step.title ?? "Plan";
      source = step;
    }
  }
  const body = source?.body;
  if (title || body) return { title: title ?? "Plan", body: typeof body === "string" ? body : "" };
}

export function collectPlanProposal(segments: readonly AssistantSegment[]): PlanProposal | undefined {
  let found: PlanProposal | undefined;
  for (const step of planSteps(segments)) {
    if (step.proposal) found = { title: step.title ?? "Plan", ...(typeof step.body === "string" && { body: step.body }) };
  }
  return found;
}
