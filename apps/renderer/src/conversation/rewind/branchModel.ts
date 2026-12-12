import type { SessionBranchGraph, SessionBranchGraphNode, SessionRewindTargetOptions } from "@omp-studio/studio-protocol";

export type BranchRow = { node: SessionBranchGraphNode; depth: number; forkChild: boolean };

/**
 * Depth-first rows for the Branches tree. Children on the active path come
 * first, the rest follow by lane, so the conversation the user is in reads
 * straight down and each other branch hangs off its fork point.
 */
export function branchRows(graph: SessionBranchGraph): BranchRow[] {
  const children = new Map<string | null, SessionBranchGraphNode[]>();
  for (const node of graph.nodes) {
    const list = children.get(node.parentId) ?? [];
    list.push(node);
    children.set(node.parentId, list);
  }
  for (const list of children.values()) list.sort((a, b) => Number(b.onActivePath) - Number(a.onActivePath) || a.lane - b.lane || a.createdAt.localeCompare(b.createdAt));
  const known = new Set(graph.nodes.map(node => node.id));
  const roots = graph.nodes.filter(node => node.parentId === null || !known.has(node.parentId));
  const rows: BranchRow[] = [];
  const seen = new Set<string>();
  const visit = (node: SessionBranchGraphNode, depth: number, forkChild: boolean) => {
    if (seen.has(node.id)) return;
    seen.add(node.id);
    rows.push({ node, depth, forkChild });
    const kids = children.get(node.id) ?? [];
    kids.forEach((child, index) => visit(child, index === 0 ? depth : depth + 1, index > 0));
  };
  roots.forEach(root => visit(root, 0, false));
  return rows;
}

/** Fork points: nodes where the conversation went more than one way. */
export function forkPoints(graph: SessionBranchGraph): SessionBranchGraphNode[] {
  return graph.nodes.filter(node => node.branchCount > 1);
}

export type Granularity = NonNullable<SessionRewindTargetOptions["granularity"]>;

/** The finest rewind point a node allows; the Runtime decides the rest. */
export function granularitiesFor(node: SessionBranchGraphNode, fine: boolean): Granularity[] {
  if (!fine) return ["turn"];
  switch (node.kind) {
    case "user": return ["turn", "message"];
    case "thinking": return ["thinking", "message", "turn"];
    case "assistantText": return ["assistantText", "message", "turn"];
    case "toolCall": return node.toolCallId ? ["toolCall", "message", "turn"] : ["message", "turn"];
    case "ask": return ["message", "turn"];
    default: return ["turn"];
  }
}

export function rewindTarget(node: SessionBranchGraphNode, granularity: Granularity): { targetId: string } & SessionRewindTargetOptions {
  return {
    targetId: node.messageId,
    granularity,
    ...(granularity === "toolCall" && node.toolCallId ? { toolCallId: node.toolCallId } : {}),
    ...((granularity === "toolCall" || granularity === "assistantText" || granularity === "thinking") && node.blockIndex !== undefined ? { blockIndex: node.blockIndex } : {}),
  };
}
