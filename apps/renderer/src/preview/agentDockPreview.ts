import type { AgentId, Generation, StudioAgentSnapshot } from "@omp-studio/studio-protocol";
import { getPreviewSideAgents } from "./fixtures";
import { isZh } from "../i18n";
import { buildPreviewHub } from "../hubPreview";

/** Demo times are relative to this instant, so every view of the story agrees on "now". */
export const PREVIEW_AGENT_EPOCH = Date.now();
const ago = (seconds: number) => new Date(PREVIEW_AGENT_EPOCH - seconds * 1000).toISOString();

/** When each agent of the shared story started and last changed, in seconds before the epoch. */
const PREVIEW_TIMES: Record<string, { started: number; updated: number; tps?: number }> = {
  "agent-019fac94": { started: 1500, updated: 2, tps: 61 },
  "agent-019fc9d2": { started: 1445, updated: 692 },
  "agent-019fcb01": { started: 812, updated: 3, tps: 46 },
  "agent-019fcb17": { started: 663, updated: 63 },
  "agent-019fcb55": { started: 438, updated: 400 },
  "agent-019fcb20": { started: 294, updated: 8, tps: 38 },
  "advisor-019fab10": { started: 1380, updated: 1200 },
  "agent-019fc8a0": { started: 1320, updated: 905 },
  "agent-019fc77e": { started: 1240, updated: 1195 },
};

/** Hub story members beyond the side fixture, in the order the lead brought them in. */
const HUB_EXTRAS =["agent-019fcb20", "agent-019fc9d2", "advisor-019fab10", "agent-019fc8a0", "agent-019fc77e"] as const;

function snapshotStatus(status: string): StudioAgentSnapshot["status"] {
  return status === "parked" || status === "idle" || status === "aborted" ? status : "running";
}

/** One fixture feeds the roster, the deck and the detail; no preview values enter Host state. */
export function getPreviewDockAgents(zh = isZh()): readonly StudioAgentSnapshot[] {
  const sideAgents = getPreviewSideAgents(zh);
  const previewHub = buildPreviewHub(PREVIEW_AGENT_EPOCH, zh);
  const mainId = sideAgents[0]!.hubId as AgentId;
  const hubAgent = (id: string) => previewHub.agents.find(row => row.id === id);
  const timed = (id: string) => {
    const time = PREVIEW_TIMES[id];
    return time === undefined ? { updatedAt: ago(0) } : { startedAt: ago(time.started), updatedAt: ago(time.updated) };
  };
  const usage = (id: string) => {
    const metrics = hubAgent(id)?.metrics;
    const tps = PREVIEW_TIMES[id]?.tps;
    if (metrics === undefined) return {};
    return { usage: {
      tokens: metrics.tokens, requests: metrics.requests, tools: metrics.tools, cost: metrics.cost, durationMs: metrics.durationMs,
      ...(metrics.contextTokens == null ? {} : { contextTokens: metrics.contextTokens }),
      ...(metrics.contextWindow == null ? {} : { contextWindow: metrics.contextWindow }),
      ...(tps === undefined ? {} : { generationTps: tps }),
    } };
  };
  const side = sideAgents.map((agent, index): StudioAgentSnapshot => {
    const hub = hubAgent(agent.hubId);
    const model = index === 0 ? previewHub.main.model : hub?.resolvedModel;
    return {
      agentId: agent.hubId as AgentId,
      generation: 1 as Generation,
      kind: index === 0 ? "main" : "task",
      displayName: agent.name,
      ...(model === undefined ? {} : { resolvedModel: model }),
      ...(index === 0 ? {} : { parentAgentId: mainId }),
      ...(hub?.modelRole === undefined ? {} : { modelRole: hub.modelRole }),
      ...(hub?.memoryDisabled === undefined ? {} : { memoryDisabled: hub.memoryDisabled }),
      ...(hub?.effectiveMaxEffort === undefined ? {} : { effectiveMaxEffort: hub.effectiveMaxEffort }),
      ...(hub?.peerMessagingEnabled === undefined ? {} : { peerMessagingEnabled: hub.peerMessagingEnabled }),
      assignment: agent.task,
      status: agent.status === "failed" ? "failed" : "running",
      stage: agent.lastTool,
      ...(hub?.completionPercent === undefined ? {} : { completionPercent: hub.completionPercent }),
      ...timed(agent.hubId),
      ...(index === 0
        ? { usage: { tokens: 48200, requests: 31, tools: 58, cost: 1.94, durationMs: 372000, contextTokens: previewHub.main.contextPct * 2000, contextWindow: 200000, generationTps: PREVIEW_TIMES[agent.hubId]?.tps ?? 0 } }
        : usage(agent.hubId)),
      ...(hub?.outputPath ? { outputPath: hub.outputPath } : {}),
      hasLiveSession: agent.status !== "failed",
      hasTranscript: true,
      unreadCount: hub?.ircUnread ?? 0,
      activeJobIds: [],
    };
  });
  // The rest of the Hub story: the nested typecheck run, the parked docs writer
  // and audit, the read-only advisor and the spike the user stopped. The roster,
  // the deck and the Hub list then show the same members.
  const extra = HUB_EXTRAS.flatMap((id): StudioAgentSnapshot[] => {
    const hub = hubAgent(id);
    if (!hub) return [];
    return [{
      agentId: id as AgentId,
      generation: 1 as Generation,
      kind: hub.kind === "advisor" ? "advisor" : "task",
      ...(hub.readOnly ? { readOnly: true } : {}),
      ...(hub.isolated ? { isolated: true } : {}),
      displayName: hub.name,
      ...(hub.resolvedModel === undefined ? {} : { resolvedModel: hub.resolvedModel }),
      ...(hub.fallback ? { modelIsFallback: true } : {}),
      ...(hub.modelRole === undefined ? {} : { modelRole: hub.modelRole }),
      parentAgentId: (hub.parentId === "main" ? mainId : hub.parentId) as AgentId,
      assignment: hub.task,
      status: snapshotStatus(hub.status),
      ...((hub.stage ?? hub.lastIntent) ? { stage: (hub.stage ?? hub.lastIntent)! } : {}),
      ...(hub.completionPercent === undefined ? {} : { completionPercent: hub.completionPercent }),
      ...timed(id),
      ...usage(id),
      ...(hub.outputPath ? { outputPath: hub.outputPath } : {}),
      ...(hub.patchPath ? { patchPath: hub.patchPath } : {}),
      ...(hub.branchName ? { branchName: hub.branchName } : {}),
      hasLiveSession: hub.status === "running" || hub.status === "idle",
      hasTranscript: true,
      unreadCount: hub.ircUnread ?? 0,
      activeJobIds: [],
    }];
  });
  // Children follow their parent in the roster's parent-first order either way.
  return withSubagent195([...side, ...extra], zh);
}

export const PREVIEW_DOCK_AGENTS: readonly StudioAgentSnapshot[] = getPreviewDockAgents();

export function previewAgentDisplay(agentId: string, zh = isZh()) {
  const fixture = getPreviewSideAgents(zh).find(agent => agent.hubId === agentId);
  return fixture ? {
    status: fixture.statusText,
    tone: fixture.waiting ? "waiting" : fixture.error ? "failed" : "running",
    duration: fixture.time,
    tokens: fixture.tokens,
    cost: fixture.cost,
  } : undefined;
}

/** v19.5.0 subagent fields on two demo members: shared task context with a retry in flight, and an extension-provided agent with limited actions. */
function withSubagent195(agents: StudioAgentSnapshot[], zh: boolean): StudioAgentSnapshot[] {
  const tasks = agents.filter(agent => agent.kind === "task");
  const [first, second] = tasks;
  return agents.map(agent => {
    if (agent === first) return {
      ...agent,
      sharedContext: zh
        ? "仓库：omp-studio\n分支：feat/omp-19.5.0-frontend\n约束：只改 apps/renderer/**，动效只用 tokens.css 与 motion.css 的令牌。\n目标：把 v19.5.0 的新界面接入真实合约，老版本 Runtime 降级为提示。"
        : "Repository: omp-studio\nBranch: feat/omp-19.5.0-frontend\nLimits: change apps/renderer/** only; motion uses tokens from tokens.css and motion.css.\nGoal: wire the v19.5.0 surfaces to the real contracts and show a notice on older Runtimes.",
      retry: { attempt: 2, maxAttempts: 4, nextRetryAt: Date.now() + 45_000, errorSummary: "429 rate_limit_error: This request would exceed your organization's rate limit." },
    };
    if (agent === second) return {
      ...agent,
      source: "extension", extensionId: "linear-sync", extensionName: "Linear Sync",
      capabilities: { canSteer: false, canFollowUp: true, canKill: true, canRevive: false,
        disabledReasons: zh ? { canSteer: "扩展未提供引导通道", canRevive: "扩展代理结束后不能恢复" } : { canSteer: "The extension has no steering channel", canRevive: "Extension agents can't be revived once finished" } },
    };
    return agent;
  });
}
