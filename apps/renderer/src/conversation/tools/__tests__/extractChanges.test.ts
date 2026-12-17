import { describe, expect, it } from "vitest";
import { extractBoundedChangesSummary, type JsonValue } from "@omp-studio/studio-protocol";
import type { AssistantSegment, ToolView } from "../../conversationViewModel";
import { buildChangesDockMeter } from "../../ChangesDockMeter";
import { sessionFileDiffs } from "../../sessionDiff";
import { collectTurnFileChanges } from "../../turnChanges";
import { applyHydratedOverlay, normalizeToolEnvelope } from "../envelope";
import { extractChanges } from "../extractChanges";

const path = "src/maths.ts";
const batch = (...tools: ToolView[]): AssistantSegment[] => [{ type: "batch", key: "batch", tools }];
function call(toolName: string, data: JsonValue, itemId = "A", isError = false): ToolView {
  const toolCallId = "reused";
  return { itemId, toolCallId, toolName, status: isError ? "failed" : "succeeded",
    result: { type: "toolResult", toolCallId, toolProjection: "native-v1", data, isError } };
}
const dispatch = (tool: string, inner: JsonValue, exitCode = 0) => ({ tool, mode: "execute", exitCode, inner });
const preview = call("ast_edit", { applied: false, fileReplacements: [{ path, count: 8 }] });

describe("settled file changes", () => {
  it("does not attribute an AST preview to a later rejection, even with the same label", () => {
    const rejected = call("reject", { action: "discard", sourceToolName: "ast_edit", sourceResultDetails: preview.result!.data! }, "B");
    expect(collectTurnFileChanges(batch(preview, rejected))).toEqual([]);
    expect(sessionFileDiffs(batch(preview, rejected)).size).toBe(0);
  });

  it("retains only landed AST replacements without inventing diff line counts", () => {
    const result = call("resolve", { action: "apply", sourceToolName: "ast_edit", sourceResultDetails: {
      applied: true, fileReplacements: [{ path, count: 2 }, { path: "failed.ts", count: 6, isError: true }],
    } }, "B", true);
    expect(extractChanges(result).map(change => change.file)).toEqual([{ path, replacements: 2, partial: true, op: "update" }]);
    expect(collectTurnFileChanges(batch(preview, result))).toMatchObject([{ path, partial: true, replacements: 2, linesUnknown: true }]);
    expect(sessionFileDiffs(batch(result)).get(path)).toEqual({ hunks: [], partial: true, truncated: true });
  });

  it("keeps an applied nested resolve after a shell failure, with the actual grouped AST patch", () => {
    const action = dispatch("resolve", { action: "apply", sourceToolName: "ast_edit", sourceResultDetails: {
      applied: true, fileReplacements: [{ path, count: 1 }], displayContent: "# src/\n## maths.ts\n-2│old\n+2│new",
    } });
    const tool = call("bash", { toolCommands: [dispatch("read", {}), action], exitCode: 5 }, "B", true);
    expect(extractChanges(tool)).toMatchObject([{ source: "Bash", dispatchIndex: 1, file: { path, partial: true } }]);
    expect(sessionFileDiffs(batch(tool)).get(path)?.hunks[0]?.lines).toMatchObject([{ text: "old" }, { text: "new" }]);
    const running: ToolView = { ...call("bash", { toolCommands: [action] }, "B"), status: "running" };
    expect(extractChanges(running)).toEqual([]);
    expect(collectTurnFileChanges(batch(preview, running, tool))).toMatchObject([{ path, replacements: 1 }]);
  });

  it("uses the one observed net write, including a complete restoration of the original bytes", () => {
    const first = dispatch("edit", { path, oldText: "first", newText: "second", diff: "-1│first\n+1│second" });
    const second = dispatch("edit", { path, oldText: "second", newText: "last", diff: "-1│second\n+1│last" });
    const net = dispatch("edit", { path, diff: "-1│first\n+1│last" });
    const changed = call("bash", { changes: [net], toolCommands: [first, second] });
    expect(collectTurnFileChanges(batch(changed))).toMatchObject([{ path, add: 1, del: 1 }]);
    expect(sessionFileDiffs(batch(changed)).get(path)?.hunks).toHaveLength(1);
    const nested = call("bash", { toolCommands: [first, second] });
    expect(collectTurnFileChanges(batch(nested))).toMatchObject([{ path, add: 1, del: 1 }]);
    expect(sessionFileDiffs(batch(nested)).get(path)?.hunks[0]?.lines).toMatchObject([
      { mark: "-", text: "first" }, { mark: "+", text: "last" },
    ]);
    const noSnapshots = call("bash", { toolCommands: [net, net] });
    expect(extractChanges(noSnapshots).map(change => change.file)).toEqual([{ path, op: "update", partial: true }]);
    expect(sessionFileDiffs(batch(noSnapshots)).get(path)).toMatchObject({
      hunks: [{ operation: "update", lines: [] }], partial: true, truncated: true,
    });
    const back = dispatch("edit", { path, oldText: "second", newText: "first" });
    expect(extractChanges(call("bash", { toolCommands: [first, back] }))).toEqual([]);
    expect(extractChanges(call("bash", { changes: [], toolCommands: [first, back] }))).toEqual([]);
  });

  it("keeps independent owners of the same call ID, and never counts an owner twice", () => {
    const data = { toolCommands: [dispatch("write", { path, newText: "one" })] };
    const first = call("bash", data), second = call("bash", data, "B");
    expect(collectTurnFileChanges(batch(first, first, second))).toMatchObject([{ path, add: 2, del: 0 }]);
    expect(sessionFileDiffs(batch(first, second)).get(path)?.hunks).toHaveLength(2);
  });

  it("treats a lone errorText as failure and an empty per-file list as authoritative", () => {
    const rows = [{ path, diff: "+1│kept" }, { path: "failed.ts", errorText: "not applied", diff: "+1│wrong" },
      { path: "denied.ts", displayErrorText: "denied" }, { path: "none.ts", isError: true }];
    const data = { toolCommands: [dispatch("edit", { perFileResults: rows }, 1)] };
    expect(collectTurnFileChanges(batch(call("bash", data)))).toMatchObject([{ path, add: 1, del: 0, partial: true }]);
    expect(extractChanges({ ...call("edit", { perFileResults: [] }), arguments: { path, diff: "+1│wrong" } })).toEqual([]);
  });

  it("keeps pre-frame write totals when only arguments are omitted or content is missing", () => {
    const tool = call("write", { resolvedPath: path });
    const args = { path, content: "x\n".repeat(125_000) };
    const summary = extractBoundedChangesSummary("write", tool.result!.data, false, args)!;
    const result = { ...tool.result!, changesSummary: summary };
    const location = { itemId: "A", toolCallId: tool.toolCallId, part: "arguments" } as const;
    const ref = { ref: "runtime.1", part: "arguments", source: "runtime", version: "v", totalBytes: JSON.stringify(args).length } as const;
    const compressed: ToolView = { ...tool, result, arguments: { path, content: "x" },
      omittedFields: [{ location, omission: { state: "deferred", ref } }] };
    for (const view of [compressed, { ...tool, result, arguments: { path } }]) {
      expect(extractChanges(view)).toMatchObject([{ summaryOnly: true, file: { path, add: 125001, del: 0 } }]);
      expect(collectTurnFileChanges(batch(view))).toMatchObject([{ path, add: 125001, del: 0, status: "added" }]);
      const files = collectTurnFileChanges(batch(view));
      expect(buildChangesDockMeter({ files, preview: false, marks: true, zh: false }).label).toBe("1 file · +125001");
      expect(sessionFileDiffs(batch(view)).get(path)).toEqual({ hunks: [], truncated: true });
    }
    const restored = applyHydratedOverlay(normalizeToolEnvelope(compressed), { arguments: args }).tool;
    expect(extractChanges(restored)[0]?.summaryOnly).toBeUndefined();
    expect(collectTurnFileChanges(batch(restored))).toEqual(collectTurnFileChanges(batch(compressed)));
  });

  it("keeps pre-frame totals before and after a 250 KiB structured field is restored", () => {
    const data = { perFileResults: [{ path, diff: "-1│before\n+1│" + "x".repeat(250 * 1024) }] };
    const ref = { part: "data", ref: "runtime.1", source: "runtime", version: "v", totalBytes: JSON.stringify(data).length } as const;
    const tool = call("edit", {});
    const compressed: ToolView = { ...tool, arguments: { path: "unrelated.ts" }, result: {
      ...tool.result!, truncated: true, omissions: { data: { state: "deferred", ref } },
      changesSummary: extractBoundedChangesSummary("edit", data)!,
    } };
    const restored = applyHydratedOverlay(normalizeToolEnvelope(compressed), { data }).tool;
    expect(extractChanges(compressed)[0]?.summaryOnly).toBe(true);
    expect(extractChanges(restored)[0]?.summaryOnly).toBeUndefined();
    expect(collectTurnFileChanges(batch(compressed))).toMatchObject([{ path, add: 1, del: 1 }]);
    expect(collectTurnFileChanges(batch(restored))).toEqual(collectTurnFileChanges(batch(compressed)));
    expect(sessionFileDiffs(batch(restored)).get(path)?.hunks[0]?.lines.length).toBe(2);
  });
});
