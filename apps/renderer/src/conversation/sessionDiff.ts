import type { JsonValue } from "@omp-studio/client-contract";

import type { ChangesDiffLine } from "../review/DiffLine";
import type { ChangesDiffHunk } from "./ChangesPanel";
import type { AssistantSegment } from "./conversationViewModel";
import { jsonString } from "./conversationViewModel";
import { astEditDisplayDiffs, normalizedPath } from "./tools/astDiff";
import { segmentChanges, editDiffRows, type FileChange } from "./tools/extractChanges";

type FileEditKind = "write" | "edit" | "ast_edit";
type DiffMark = "+" | "-" | " ";
type DiffBlock = {
  readonly kind: FileEditKind;
  readonly lines: readonly ChangesDiffLine[];
  readonly truncated?: boolean;
  readonly partial?: boolean;
  readonly source?: "Bash" | "Eval";
  readonly toolCallId?: string;
  readonly parentToolCallId?: string;
  readonly operation?: FileChange["file"]["op"];
  readonly sourcePath?: string;
};

export type SessionFileDiff = {
  readonly hunks: readonly ChangesDiffHunk[];
  readonly truncated?: boolean;
  readonly partial?: boolean;
};

const PATCH_LINE_CAP = 500;
const BLOCK_LABEL: Readonly<Record<FileEditKind, string>> = {
  write: "Write",
  edit: "Edit",
  ast_edit: "AST Edit",
};

function diffLine(mark: DiffMark, oldLn: string, newLn: string, text: string): ChangesDiffLine {
  return { kind: "row", mark, oldLn: mark === "+" ? "" : oldLn, newLn: mark === "-" ? "" : newLn, text };
}

function editLines(diff: JsonValue | undefined): ChangesDiffLine[] {
  return editDiffRows(diff).map(row => ({ kind: "row", ...row }));
}

function contentLines(content: JsonValue | undefined): string[] | undefined {
  if (typeof content === "string") return content.length === 0 ? [] : content.split("\n");
  if (!Array.isArray(content)) return undefined;
  return content.map((entry) => typeof entry === "string" ? entry : String(entry ?? ""));
}

function addBlock(files: Map<string, DiffBlock[]>, path: string | undefined, block: DiffBlock): void {
  const normalized = normalizedPath(path);
  if (normalized === undefined) return;
  const blocks = files.get(normalized);
  if (blocks === undefined) files.set(normalized, [block]);
  else blocks.push(block);
}

function linesFor(change: FileChange): ChangesDiffLine[] {
  const { args, fields, kind, file } = change;
  if (kind === "write") {
    const lines = contentLines(fields.newText ?? args.content) ?? [];
    return lines.map((text, index) => diffLine("+", "", String(index + 1), text));
  }
  if (kind === "edit") return editLines(fields.diff);
  const before = contentLines(fields.before) ?? [], after = contentLines(fields.after) ?? [];
  if (before.length || after.length) return [
    ...before.map(text => diffLine("-", "", "", text)),
    ...after.map(text => diffLine("+", "", "", text)),
  ];
  const display = jsonString(fields.displayContent);
  const rows = display && astEditDisplayDiffs(display).get(file.path);
  return rows ? rows.map(row => ({ kind: "row", ...row })) : [];
}

export function sessionFileDiffs(segments: readonly AssistantSegment[]): ReadonlyMap<string, SessionFileDiff> {
  const files = new Map<string, DiffBlock[]>();
  for (const { tool, change } of segmentChanges(segments)) {
    const lines = linesFor(change);
    addBlock(files, change.file.path, {
      kind: change.kind,
      lines: lines.slice(0, PATCH_LINE_CAP),
      ...(change.file.op === "move" && { operation: change.file.op }),
      ...(change.file.sourcePath && { sourcePath: change.file.sourcePath }),
      ...(change.source && {
        source: change.source, toolCallId: tool.toolCallId,
        ...(tool.parentToolCallId && { parentToolCallId: tool.parentToolCallId }),
        operation: change.file.op,
      }),
      ...(change.file.partial && { partial: true }),
      ...((change.summaryOnly || change.fields.diffOmitted || lines.length > PATCH_LINE_CAP ||
        (change.kind === "ast_edit" && !lines.length)) && { truncated: true }),
    });
  }

  const result = new Map<string, SessionFileDiff>();
  for (const [path, blocks] of files) {
    const visibleBlocks = blocks.filter(block => block.lines.length > 0 || block.operation !== undefined);
    result.set(path, {
      hunks: visibleBlocks.map((block, index) => ({
        hunkLabel: `@@ ${block.source ? `${block.source} · ` : ""}${BLOCK_LABEL[block.kind]} · ${index + 1}/${visibleBlocks.length} @@`,
        lines: block.lines,
        ...(block.toolCallId === undefined ? {} : { toolCallId: block.toolCallId }),
        ...(block.parentToolCallId === undefined ? {} : { parentToolCallId: block.parentToolCallId }),
        ...(block.operation === undefined ? {} : { operation: block.operation }),
        ...(block.sourcePath && { sourcePath: block.sourcePath }),
      })),
      ...(blocks.some((block) => block.truncated === true) ? { truncated: true } : {}),
      ...(blocks.some((block) => block.partial === true) ? { partial: true } : {}),
    });
  }
  return result;
}
