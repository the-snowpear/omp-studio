import type { CanvasEdge, CanvasNode } from "@omp-studio/studio-protocol";
import { NODE_BOUNDS, clampNumber, estimatedHeight } from "./sizing";

export type AlignAxis = "left" | "centerX" | "right" | "top" | "centerY" | "bottom";
export type DistributeAxis = "horizontal" | "vertical";
export type MeasuredSize = { readonly width: number; readonly height: number };
export type MeasuredMap = ReadonlyMap<string, MeasuredSize>;

function boxOf(node: CanvasNode, measured?: MeasuredMap) {
  const m = measured?.get(node.id);
  const w = node.w ?? (m && m.width > 0 ? m.width : NODE_BOUNDS[node.kind].defaultWidth);
  const h = node.h ?? (m && m.height > 0 ? m.height : estimatedHeight(node));
  return { x: node.x, y: node.y, w, h };
}

export function alignNodes(
  nodes: readonly CanvasNode[],
  selectedIds: readonly string[],
  axis: AlignAxis,
  measured?: MeasuredMap,
): readonly CanvasNode[] {
  const picked = new Set(selectedIds);
  const items = nodes.filter((n) => picked.has(n.id));
  if (items.length < 2) return nodes;
  const boxes = new Map(items.map((n) => [n.id, boxOf(n, measured)]));
  const xs = [...boxes.values()].map((b) => b.x);
  const rights = [...boxes.values()].map((b) => b.x + b.w);
  const ys = [...boxes.values()].map((b) => b.y);
  const bottoms = [...boxes.values()].map((b) => b.y + b.h);
  const minX = Math.min(...xs), maxR = Math.max(...rights);
  const minY = Math.min(...ys), maxB = Math.max(...bottoms);
  const midX = (minX + maxR) / 2, midY = (minY + maxB) / 2;

  let changed = false;
  const next = nodes.map((n) => {
    const b = boxes.get(n.id);
    if (!b) return n;
    let x = n.x;
    let y = n.y;
    if (axis === "left") x = Math.round(minX);
    else if (axis === "centerX") x = Math.round(midX - b.w / 2);
    else if (axis === "right") x = Math.round(maxR - b.w);
    else if (axis === "top") y = Math.round(minY);
    else if (axis === "centerY") y = Math.round(midY - b.h / 2);
    else if (axis === "bottom") y = Math.round(maxB - b.h);
    if (x === n.x && y === n.y) return n;
    changed = true;
    return { ...n, x, y };
  });
  return changed ? next : nodes;
}

export function distributeNodes(
  nodes: readonly CanvasNode[],
  selectedIds: readonly string[],
  axis: DistributeAxis,
  measured?: MeasuredMap,
): readonly CanvasNode[] {
  const picked = new Set(selectedIds);
  const items = nodes.filter((n) => picked.has(n.id));
  if (items.length < 3) return nodes;

  const entries = items
    .map((n) => ({ node: n, box: boxOf(n, measured) }))
    .sort((a, b) => (axis === "horizontal" ? a.box.x - b.box.x || a.box.y - b.box.y : a.box.y - b.box.y || a.box.x - b.box.x));

  const first = entries[0]!;
  const last = entries.at(-1)!;
  const span =
    axis === "horizontal"
      ? last.box.x + last.box.w - first.box.x
      : last.box.y + last.box.h - first.box.y;
  const occupied = entries.reduce((sum, e) => sum + (axis === "horizontal" ? e.box.w : e.box.h), 0);
  const gap = (span - occupied) / (entries.length - 1);

  const updates = new Map<string, { x: number; y: number }>();
  let cursor = axis === "horizontal" ? first.box.x + first.box.w + gap : first.box.y + first.box.h + gap;
  for (let i = 1; i < entries.length - 1; i++) {
    const e = entries[i]!;
    if (axis === "horizontal") {
      updates.set(e.node.id, { x: Math.round(cursor), y: e.node.y });
      cursor += e.box.w + gap;
    } else {
      updates.set(e.node.id, { x: e.node.x, y: Math.round(cursor) });
      cursor += e.box.h + gap;
    }
  }

  let changed = false;
  const next = nodes.map((n) => {
    const pos = updates.get(n.id);
    if (!pos || (pos.x === n.x && pos.y === n.y)) return n;
    changed = true;
    return { ...n, x: pos.x, y: pos.y };
  });
  return changed ? next : nodes;
}

export function matchNodeWidth(
  nodes: readonly CanvasNode[],
  selectedIds: readonly string[],
  measured?: MeasuredMap,
): readonly CanvasNode[] {
  const picked = new Set(selectedIds);
  const items = nodes.filter((n) => picked.has(n.id));
  if (items.length < 2) return nodes;
  const reference = boxOf(items[0]!, measured).w;

  let changed = false;
  const next = nodes.map((n) => {
    if (!picked.has(n.id)) return n;
    const b = NODE_BOUNDS[n.kind];
    const targetW = Math.round(clampNumber(reference, b.minWidth, b.maxWidth));
    if (n.w === targetW) return n;
    changed = true;
    return { ...n, w: targetW };
  });
  return changed ? next : nodes;
}

const COL_GAP = 104;
const ROW_GAP = 40;
const snap = (v: number) => Math.round(v / 16) * 16;

/** Layer the canvas DAG left-to-right without overlapping custom node sizes. */
export function autoArrangeGraph(
  nodes: readonly CanvasNode[],
  edges: readonly CanvasEdge[],
  measured?: MeasuredMap,
): readonly CanvasNode[] {
  if (nodes.length < 2) return nodes;
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const boxes = new Map(nodes.map((n) => [n.id, boxOf(n, measured)]));
  const incoming = new Map<string, string[]>(nodes.map((n) => [n.id, []]));
  const outgoing = new Map<string, string[]>(nodes.map((n) => [n.id, []]));
  const inDegree = new Map<string, number>(nodes.map((n) => [n.id, 0]));

  for (const e of edges) {
    if (!byId.has(e.source) || !byId.has(e.target) || e.source === e.target) continue;
    outgoing.get(e.source)!.push(e.target);
    incoming.get(e.target)!.push(e.source);
    inDegree.set(e.target, (inDegree.get(e.target) ?? 0) + 1);
  }

  // Kahn topological walk computing longest-path column depth.
  const depth = new Map<string, number>();
  const queue = nodes
    .filter((n) => (inDegree.get(n.id) ?? 0) === 0)
    .sort((a, b) => a.x - b.x || a.y - b.y)
    .map((n) => n.id);
  for (const id of queue) depth.set(id, 0);

  let head = 0;
  while (head < queue.length) {
    const id = queue[head++]!;
    const d = depth.get(id) ?? 0;
    for (const nextId of outgoing.get(id) ?? []) {
      depth.set(nextId, Math.max(depth.get(nextId) ?? 0, d + 1));
      const rem = (inDegree.get(nextId) ?? 1) - 1;
      inDegree.set(nextId, rem);
      if (rem === 0) queue.push(nextId);
    }
  }
  // Fallback for any disconnected cycle remnants.
  for (const n of nodes) if (!depth.has(n.id)) depth.set(n.id, 0);

  const columns = new Map<number, CanvasNode[]>();
  for (const n of nodes) {
    const col = depth.get(n.id) ?? 0;
    const list = columns.get(col) ?? [];
    list.push(n);
    columns.set(col, list);
  }

  const originX = snap(Math.min(...nodes.map((n) => n.x)));
  const originY = snap(Math.min(...nodes.map((n) => n.y)));
  const orderedCols = [...columns.keys()].sort((a, b) => a - b);

  // Place column by column; order each column by mean placed upstream Y to minimize wire crossings.
  const placed = new Map<string, { x: number; y: number }>();
  let cursorX = originX;
  for (const colIndex of orderedCols) {
    const col = columns.get(colIndex)!;
    col.sort((a, b) => {
      const meanY = (id: string) => {
        const parents = (incoming.get(id) ?? []).filter((p) => placed.has(p));
        if (!parents.length) return byId.get(id)!.y;
        return parents.reduce((sum, p) => sum + placed.get(p)!.y + boxes.get(p)!.h / 2, 0) / parents.length;
      };
      return meanY(a.id) - meanY(b.id) || a.y - b.y || a.x - b.x;
    });

    let cursorY = originY;
    let maxColW = 0;
    for (const n of col) {
      const b = boxes.get(n.id)!;
      placed.set(n.id, { x: snap(cursorX), y: snap(cursorY) });
      cursorY += b.h + ROW_GAP;
      maxColW = Math.max(maxColW, b.w);
    }
    cursorX += maxColW + COL_GAP;
  }

  let changed = false;
  const next = nodes.map((n) => {
    const pos = placed.get(n.id);
    if (!pos || (pos.x === n.x && pos.y === n.y)) return n;
    changed = true;
    return { ...n, x: pos.x, y: pos.y };
  });
  return changed ? next : nodes;
}
