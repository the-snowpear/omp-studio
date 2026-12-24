import { describe, expect, it } from "vitest";
import type { CanvasEdge, CanvasNode } from "@omp-studio/studio-protocol";
import { alignNodes, autoArrangeGraph, distributeNodes, matchNodeWidth } from "./arrange";

const node = (id: string, kind: CanvasNode["kind"], x: number, y: number, w?: number, h?: number): CanvasNode => ({
  id,
  kind,
  x,
  y,
  ...(w !== undefined ? { w } : {}),
  ...(h !== undefined ? { h } : {}),
});

describe("canvas arrangement helpers", () => {
  it("aligns selected nodes along all axes while leaving unselected nodes untouched", () => {
    const nodes = [
      node("a", "text", 100, 50, 200, 120),
      node("b", "image", 240, 220, 300, 200),
      node("other", "text", 900, 900, 240, 100),
    ];
    const left = alignNodes(nodes, ["a", "b"], "left");
    expect(left.map((n) => n.x)).toEqual([100, 100, 900]);

    const right = alignNodes(nodes, ["a", "b"], "right");
    expect(right.map((n) => n.x)).toEqual([340, 240, 900]);

    const centerY = alignNodes(nodes, ["a", "b"], "centerY");
    // Bounds Y: 50 .. 420 -> midY = 235
    expect(centerY[0]!.y).toBe(175);
    expect(centerY[1]!.y).toBe(135);
    expect(centerY[2]!.y).toBe(900);
  });

  it("distributes three or more nodes evenly between outer anchors", () => {
    const nodes = [
      node("a", "text", 0, 0, 200, 100),
      node("b", "text", 210, 0, 200, 100),
      node("c", "text", 600, 0, 200, 100),
    ];
    const spread = distributeNodes(nodes, ["a", "b", "c"], "horizontal");
    expect(spread.map((n) => n.x)).toEqual([0, 300, 600]);
  });

  it("matches widths to the first selected card clamped to each kind's bounds", () => {
    const nodes = [
      node("a", "text", 0, 0, 200),
      node("b", "gen.image", 300, 0, 420),
    ];
    const matched = matchNodeWidth(nodes, ["a", "b"]);
    expect(matched[0]!.w).toBe(200);
    // Generator minWidth is 260, so clamping prevents crushing its controls.
    expect(matched[1]!.w).toBe(260);
  });

  it("auto-arranges a DAG left-to-right without overlapping tall custom cards", () => {
    const nodes = [
      node("imgA", "image", 500, 400, 280, 520),
      node("imgB", "image", 480, 420, 280, 260),
      node("cmp", "compare", 20, 30, 400, 360),
    ];
    const edges: CanvasEdge[] = [
      { id: "e1", source: "imgA", target: "cmp", targetPort: "imageA" },
      { id: "e2", source: "imgB", target: "cmp", targetPort: "imageB" },
    ];
    const arranged = autoArrangeGraph(nodes, edges);
    const byId = new Map(arranged.map((n) => [n.id, n]));
    const a = byId.get("imgA")!;
    const b = byId.get("imgB")!;
    const c = byId.get("cmp")!;
    // Inputs stay left of compare, and imgB clears imgA's 520px height.
    expect(c.x).toBeGreaterThan(a.x + 280);
    expect(b.y).toBeGreaterThanOrEqual(a.y + 520);
  });
});
