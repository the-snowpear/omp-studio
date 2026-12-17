import { expect, it } from "vitest";
import type { ToolView } from "./conversationViewModel";
import { chainItemDetail, toolTarget } from "./tools/batchMeta";

function bash(programs: string[]): ToolView {
  const script = programs.join(" | ");
  const nodes = programs.flatMap((program, index) => {
    const lo = script.indexOf(program), hi = lo + program.length;
    return [{ k: "simple", lo, hi, res: "external", at: index }, { k: "word", lo, hi, p: index * 2 }];
  });
  return {
    toolName: "bash", toolCallId: "b", status: "succeeded", arguments: { command: "run the full script" },
    result: { type: "toolResult", toolName: "bash", toolCallId: "b", output: "", isError: false,
      data: { trace: { v: 1, script, units: [{ at: 0, nodes }] } } },
  };
}

for (const title of [toolTarget, chainItemDetail]) {
  it(`${title.name} uses the multi-program trace, preserving single commands and untraced scripts`, () => {
    expect(title(bash(["rg", "sed", "python3"]))).toBe("rg · sed · python3");
    expect(title(bash(["rg"]))).toBe("run the full script");
    expect(title({ toolName: "bash", toolCallId: "b", status: "running", arguments: { cmd: "ls -la" } })).toBe("ls -la");
  });
}
