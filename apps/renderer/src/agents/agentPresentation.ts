import { agentModelTitle } from "./agentModelLabel";
import type { StudioAgentSnapshot } from "@omp-studio/studio-protocol";
import { previewAgentDisplay } from "../preview/agentDockPreview";

/** Spawn time for roster ordering; unparsable or missing values sort last. */
function agentSpawnTime(agent: StudioAgentSnapshot): number {
  const parsed = Date.parse(agent.startedAt ?? "");
  return Number.isFinite(parsed) ? parsed : 0;
}
/** Siblings in newest-spawned-first order; the stable sort keeps the input
   order for equal timestamps (e.g. agents without a start time). */
function siblingsNewestFirst(list: readonly StudioAgentSnapshot[]): StudioAgentSnapshot[] {
  return [...list].sort((a, b) => agentSpawnTime(b) - agentSpawnTime(a));
}
/** Parent-first tree with newest-spawned siblings on top; lifecycle/usage
   updates never reorder siblings (only a new spawn changes the order). */
export function agentRosterRows(agents: readonly StudioAgentSnapshot[]) {
  const byId = new Map(agents.map(agent => [String(agent.agentId), agent]));
  const children = new Map<string, StudioAgentSnapshot[]>();
  for (const agent of agents) {
    const parent = agent.parentAgentId !== undefined && byId.has(agent.parentAgentId) ? String(agent.parentAgentId) : "";
    const list = children.get(parent) ?? [];
    list.push(agent); children.set(parent, list);
  }
  const result: { agent: StudioAgentSnapshot; depth: number }[] = [];
  const seen = new Set<string>();
  function visit(agent: StudioAgentSnapshot, depth: number) {
    if (seen.has(agent.agentId)) return;
    seen.add(agent.agentId); result.push({ agent, depth });
    for (const child of siblingsNewestFirst(children.get(agent.agentId) ?? [])) visit(child, depth + 1);
  }
  for (const agent of siblingsNewestFirst(children.get("") ?? [])) visit(agent, 0);
  for (const agent of siblingsNewestFirst(agents)) visit(agent, 0);
  return result;
}

export function agentStatusText(status: string, zh: boolean): string {
  const labels: Record<string, string> = zh
    ? { starting: "启动中", running: "运行中", idle: "空闲", parked: "已停靠", reviving: "恢复中", aborted: "已停止", failed: "失败", released: "已释放" }
    : { starting: "Starting", running: "Running", idle: "Idle", parked: "Parked", reviving: "Reviving", aborted: "Stopped", failed: "Failed", released: "Released" };
  return labels[status] ?? status;
}

export function agentPresentation(agent: StudioAgentSnapshot, preview: boolean, zh: boolean) {
  const demo = preview ? previewAgentDisplay(agent.agentId, zh) : undefined;
  const tone = demo?.tone ?? agent.status;
  const status = demo?.status ?? agentStatusText(agent.status, zh);
  // Waiting comes from the explicit demo adapter only. Runtime lifecycle alone
  // cannot associate a pending interaction with an individual child Agent.
  const compactStatus = tone === "waiting" ? zh ? "待处理" : "Waiting" : agentStatusText(agent.status, zh);
  const model = agent.resolvedModel?.trim() || undefined;
  return { demo, tone, status, compactStatus, model,
    modelTitle: agentModelTitle(agent, model, zh),
    modelLabel: model?.includes("/") ? model.slice(model.indexOf("/") + 1) : model ?? (zh ? "模型未知" : "Unknown model"),
  };
}
