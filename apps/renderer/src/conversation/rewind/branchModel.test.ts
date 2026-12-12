import { describe, expect, it } from "vitest";
import { previewBranchGraph } from "../../preview/runtime195Preview";
import { branchRows, forkPoints, granularitiesFor, rewindTarget } from "./branchModel";

describe("branch map model", () => {
  const graph = previewBranchGraph(Date.parse("2026-12-12T08:00:00Z"), false);
  it("lists the active path first and hangs other branches off their fork", () => {
    const rows = branchRows(graph);
    expect(rows.map(row => row.node.id).slice(0, 4)).toEqual(["u1", "a1", "t1", "t2"]);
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
    expect(granularitiesFor(tool, false)).toEqual(["turn"]);
    expect(rewindTarget(tool, "toolCall")).toMatchObject({ targetId: "m-t2", toolCallId: "call_edit_2", blockIndex: 2 });
    expect(rewindTarget(tool, "turn")).toEqual({ targetId: "m-t2", granularity: "turn" });
  });
});
