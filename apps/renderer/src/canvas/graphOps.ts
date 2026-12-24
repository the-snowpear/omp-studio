import type { XYPosition } from "@xyflow/react";
import type { CanvasDocument, CanvasEdge, CanvasGenKind, CanvasNode, CanvasPort } from "@omp-studio/studio-protocol";
import type { ResizeCommit } from "./nodes/NodeFields";
import { NODE_BOUNDS } from "./sizing";

export type NodeClipboard = {
  readonly nodes: readonly CanvasNode[];
  readonly edges: readonly CanvasEdge[];
};

export type GenSettingsClipboard = {
  readonly kind: CanvasGenKind;
  readonly model?: string;
  readonly params: Record<string, unknown>;
};

export function applyNodeResize(
  nodes: readonly CanvasNode[],
  id: string,
  next: ResizeCommit,
): { readonly nodes: readonly CanvasNode[]; readonly changed: boolean } {
  let changed = false;
  const updated = nodes.map((n) => {
    if (n.id !== id) return n;
    const x = next.x ?? n.x;
    const y = next.y ?? n.y;
    const w = next.setsW ? next.w : n.w;
    const h = next.setsH ? next.h : n.h;
    if (x === n.x && y === n.y && w === n.w && h === n.h) return n;
    changed = true;
    const { w: _ow, h: _oh, ...base } = n;
    return {
      ...base,
      x,
      y,
      ...(w !== undefined ? { w } : {}),
      ...(h !== undefined ? { h } : {}),
    };
  });
  return { nodes: changed ? updated : nodes, changed };
}

export function resetNodeDimensions(
  nodes: readonly CanvasNode[],
  ids: readonly string[],
  axes: "w" | "h" | "both" = "both",
): readonly CanvasNode[] {
  if (!ids.length) return nodes;
  const set = new Set(ids);
  let changed = false;
  const updated = nodes.map((n) => {
    if (!set.has(n.id)) return n;
    const dropW = (axes === "w" || axes === "both") && n.w !== undefined;
    const dropH = (axes === "h" || axes === "both") && n.h !== undefined;
    if (!dropW && !dropH) return n;
    changed = true;
    const { w, h, ...rest } = n;
    return {
      ...rest,
      ...(!dropW && w !== undefined ? { w } : {}),
      ...(!dropH && h !== undefined ? { h } : {}),
    };
  });
  return changed ? updated : nodes;
}

export function swapCompareEdges(edges: readonly CanvasEdge[], compareId: string): readonly CanvasEdge[] {
  let changed = false;
  const updated = edges.map((e) => {
    if (e.target !== compareId) return e;
    if (e.targetPort === "imageA") {
      changed = true;
      return { ...e, targetPort: "imageB" as const };
    }
    if (e.targetPort === "imageB") {
      changed = true;
      return { ...e, targetPort: "imageA" as const };
    }
    return e;
  });
  return changed ? updated : edges;
}

export function snapshotSelection(doc: CanvasDocument, ids: readonly string[]): NodeClipboard | null {
  const picked = new Set(ids);
  const chosen = doc.nodes.filter((n) => picked.has(n.id));
  if (!chosen.length) return null;
  const internalEdges = doc.edges.filter(
    (e) => e.targetPort !== "result" && picked.has(e.source) && picked.has(e.target),
  );
  return {
    nodes: chosen.map((n) => {
      const { run: _old, ...item } = n;
      return structuredClone(item);
    }),
    edges: internalEdges.map((e) => ({ ...e })),
  };
}

export function instantiateClipboard(
  clip: NodeClipboard,
  placement: { readonly mode: "offset"; readonly dx: number; readonly dy: number } | { readonly mode: "anchor"; readonly point: XYPosition },
): { readonly nodes: readonly CanvasNode[]; readonly edges: readonly CanvasEdge[] } {
  const minX = Math.min(...clip.nodes.map((n) => n.x));
  const minY = Math.min(...clip.nodes.map((n) => n.y));
  const idMap = new Map<string, string>();
  const nodes = clip.nodes.map((n) => {
    const newId = crypto.randomUUID();
    idMap.set(n.id, newId);
    const x = placement.mode === "offset" ? n.x + placement.dx : Math.round(placement.point.x + (n.x - minX));
    const y = placement.mode === "offset" ? n.y + placement.dy : Math.round(placement.point.y + (n.y - minY));
    return { ...structuredClone(n), id: newId, x, y };
  });
  const edges = clip.edges
    .filter((e) => idMap.has(e.source) && idMap.has(e.target))
    .map((e) => ({ ...e, id: crypto.randomUUID(), source: idMap.get(e.source)!, target: idMap.get(e.target)! }));
  return { nodes, edges };
}

export function renameCanvasNode(nodes: readonly CanvasNode[], id: string, rawTitle: string): readonly CanvasNode[] {
  const trimmed = rawTitle.trim().slice(0, 200);
  let changed = false;
  const updated = nodes.map((n) => {
    if (n.id !== id) return n;
    if (!trimmed) {
      if (n.title === undefined) return n;
      changed = true;
      const { title: _old, ...rest } = n;
      return rest;
    }
    if (n.title === trimmed) return n;
    changed = true;
    return { ...n, title: trimmed };
  });
  return changed ? updated : nodes;
}

export function findComparablePair(doc: CanvasDocument, genId: string): readonly [string, string] | undefined {
  const outputs = doc.edges
    .filter((e) => e.source === genId && e.targetPort === "result")
    .map((e) => doc.nodes.find((n) => n.id === e.target && n.kind === "image"))
    .filter((n): n is CanvasNode => !!n)
    .sort((a, b) => a.y - b.y);
  if (outputs.length >= 2) return [outputs[0]!.id, outputs[1]!.id];
  if (outputs.length === 1) {
    const inputImg = doc.edges
      .filter((e) => e.target === genId && (e.targetPort === "inputs" || e.targetPort === "firstFrame"))
      .map((e) => doc.nodes.find((n) => n.id === e.source && n.kind === "image"))
      .find((n): n is CanvasNode => !!n);
    if (inputImg) return [inputImg.id, outputs[0]!.id];
  }
  return undefined;
}

export function orderImagePair(doc: CanvasDocument, pair: readonly [string, string]): readonly [CanvasNode, CanvasNode] | undefined {
  const first = doc.nodes.find((n) => n.id === pair[0] && n.kind === "image");
  const second = doc.nodes.find((n) => n.id === pair[1] && n.kind === "image");
  if (!first || !second) return undefined;
  return first.x < second.x || (first.x === second.x && first.y <= second.y) ? [first, second] : [second, first];
}

export function splitParagraphs(text: string): readonly string[] {
  return text
    .trim()
    .split(/\r?\n\s*\r?\n/u)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function buildSplitTextNodes(node: CanvasNode): { readonly firstText: string; readonly extras: readonly CanvasNode[] } | null {
  if (node.kind !== "text" || !node.text) return null;
  const parts = splitParagraphs(node.text);
  if (parts.length < 2) return null;
  const extras: CanvasNode[] = parts.slice(1).map((text, i) => ({
    id: crypto.randomUUID(),
    kind: "text",
    x: node.x,
    y: node.y + (i + 1) * 196,
    ...(node.w !== undefined ? { w: node.w } : {}),
    text,
  }));
  return { firstText: parts[0]!, extras };
}

export function buildMergedTextNode(
  doc: CanvasDocument,
  ids: readonly string[],
  place: (origin: XYPosition) => XYPosition,
): CanvasNode | null {
  const picked = doc.nodes
    .filter((n) => ids.includes(n.id) && n.kind === "text")
    .sort((a, b) => a.y - b.y || a.x - b.x);
  if (picked.length < 2) return null;
  const merged = picked
    .map((n) => n.text?.trim() ?? "")
    .filter(Boolean)
    .join("\n\n")
    .slice(0, 20000);
  const anchor = picked[0]!;
  const rightEdge = Math.max(...picked.map((n) => n.x + (n.w ?? NODE_BOUNDS[n.kind].defaultWidth)));
  const point = place({ x: rightEdge + 96, y: anchor.y });
  return { id: crypto.randomUUID(), kind: "text", ...point, text: merged };
}

export function buildExtractedPrompt(
  node: CanvasNode,
  place: (origin: XYPosition) => XYPosition,
): { readonly created: CanvasNode; readonly nextParams: Record<string, unknown>; readonly port: CanvasPort } | null {
  const port: "text" | "prompt" = node.kind === "gen.speech" ? "text" : "prompt";
  const text = typeof node.params?.[port] === "string" ? String(node.params[port]).trim() : "";
  if (!text) return null;
  const point = place({ x: node.x - NODE_BOUNDS.text.defaultWidth - 96, y: node.y });
  const created: CanvasNode = { id: crypto.randomUUID(), kind: "text", ...point, text };
  const nextParams = { ...node.params };
  delete nextParams[port];
  return { created, nextParams, port };
}

export function snapshotGenSettings(node: CanvasNode): GenSettingsClipboard | null {
  if (!node.kind.startsWith("gen.")) return null;
  const params = { ...node.params };
  delete params.prompt;
  delete params.text;
  return {
    kind: node.kind as CanvasGenKind,
    ...(node.model ? { model: node.model } : {}),
    params: structuredClone(params),
  };
}

export function mergePastedGenSettings(node: CanvasNode, clip: GenSettingsClipboard): Partial<CanvasNode> | null {
  if (clip.kind !== node.kind) return null;
  const { prompt, text } = node.params ?? {};
  return {
    model: clip.model ?? "",
    params: {
      ...structuredClone(clip.params),
      ...(prompt !== undefined ? { prompt } : {}),
      ...(text !== undefined ? { text } : {}),
    },
  };
}

export function stripGenParams(node: CanvasNode): Record<string, unknown> {
  const { prompt, text } = node.params ?? {};
  return {
    ...(prompt !== undefined ? { prompt } : {}),
    ...(text !== undefined ? { text } : {}),
  };
}
