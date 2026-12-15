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
  const pending = roots.reverse().map(node => ({ node, depth: 0, forkChild: false }));
  while (pending.length) {
    const row = pending.pop()!;
    if (seen.has(row.node.id)) continue;
    seen.add(row.node.id);
    rows.push(row);
    const kids = children.get(row.node.id) ?? [];
    for (let index = kids.length - 1; index >= 0; index--) {
      pending.push({ node: kids[index]!, depth: row.depth + Number(index > 0), forkChild: index > 0 });
    }
  }
  return rows;
}

/** Fork points: nodes where the conversation went more than one way. */
export function forkPoints(graph: SessionBranchGraph): SessionBranchGraphNode[] {
  return graph.nodes.filter(node => node.branchCount > 1);
}

export type Granularity = NonNullable<SessionRewindTargetOptions["granularity"]>;

/** The finest rewind point a node allows; the Runtime decides the rest. */
export function granularitiesFor(node: SessionBranchGraphNode, fine: boolean): Granularity[] {
  if (node.ownerSessionId) return [];
  const turn = node.kind === "user" && node.onActivePath;
  if (!fine) return turn ? ["turn"] : [];
  if (turn) return ["turn", "message"];
  if (node.blockIndex !== undefined && (node.kind === "thinking" || node.kind === "assistantText")) {
    return [node.kind, "message"];
  }
  if (node.kind === "toolCall" && node.toolCallId && node.blockIndex !== undefined) return ["toolCall", "message"];
  return ["message"];
}

export function rewindTarget(node: SessionBranchGraphNode, granularity: Granularity): { targetId: string } & SessionRewindTargetOptions {
  return {
    targetId: node.messageId,
    granularity,
    ...(granularity === "toolCall" && node.toolCallId ? { toolCallId: node.toolCallId } : {}),
    ...((granularity === "toolCall" || granularity === "assistantText" || granularity === "thinking") && node.blockIndex !== undefined ? { blockIndex: node.blockIndex } : {}),
  };
}
