import { describe, expect, it } from "vitest";
import { previewBranchGraph } from "../../preview/runtime195Preview";
import { branchRows, forkPoints, granularitiesFor, rewindTarget } from "./branchModel";

describe("branch map model", () => {
  const graph = previewBranchGraph(Date.parse("2026-12-12T08:00:00Z"), false);
  it("lists the active path first and hangs other branches off their fork", () => {
    const rows = branchRows(graph);
    expect(rows.map(row => row.node.id).slice(0, 5)).toEqual(["u1", "a1", "thought", "t1", "t2"]);
    const fork = rows.find(row => row.node.id === "u3")!;
    expect(fork.forkChild).toBe(true);
    expect(fork.depth).toBe(1);
    expect(rows).toHaveLength(graph.nodes.length);
  });
  it("finds fork points", () => {
    expect(forkPoints(graph).map(node => node.id)).toEqual(["a1", "t2"]);
  });
  it("offers tool-call rewind only with fine-grained support", () => {
    const tool = graph.nodes.find(node => node.id === "t2")!;
    expect(granularitiesFor(tool, true)[0]).toBe("toolCall");
    expect(granularitiesFor(tool, false)).toEqual([]);
    expect(rewindTarget(tool, "toolCall")).toMatchObject({ targetId: "m-t2", toolCallId: "call_edit_2", blockIndex: 2 });
    expect(granularitiesFor(tool, true)).not.toContain("turn");
    const thought = graph.nodes.find(node => node.kind === "thinking")!;
    expect(rewindTarget(thought, "thinking")).toEqual({ targetId: thought.messageId, granularity: "thinking", blockIndex: 0 });
    expect(granularitiesFor(graph.nodes.find(node => node.id === "a4")!, true)).toEqual(["message"]);
    expect(granularitiesFor(graph.nodes.find(node => node.id === "u3")!, true)).toEqual([]);
  });
});
