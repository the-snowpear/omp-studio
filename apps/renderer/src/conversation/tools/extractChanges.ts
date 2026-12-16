import type { JsonValue } from "@omp-studio/client-contract";
import { appliedToolChanges, toolOwnerKey, type ToolChangeSummary } from "@omp-studio/studio-protocol";
import { type AssistantSegment, type ToolView, jsonRecord, jsonString } from "../conversationViewModel";
import { normalizeToolEnvelope, toolResultFields, type ToolRecord } from "./envelope";

export type EditDiffRow = {
  readonly mark: "+" | "-" | " ";
  readonly oldLn: string;
  readonly newLn: string;
  readonly text: string;
};

/** Native numbered diff rows and legacy unified diffs; no submitted edit input is interpreted. */
export function editDiffRows(diff: JsonValue | undefined): EditDiffRow[] {
  const rows: EditDiffRow[] = [];
  const push = (mark: "+" | "-" | " ", oldLn: string, newLn: string, text: string) => {
    rows.push({ mark, oldLn: mark === "+" ? "" : oldLn, newLn: mark === "-" ? "" : newLn, text });
  };
  if (Array.isArray(diff)) {
    for (const row of diff) {
      if (!Array.isArray(row)) continue;
      const mark = row[0] === "+" || row[0] === "-" ? row[0] : " ";
      push(mark, String(row[1] ?? ""), String(row[2] ?? ""), String(row[3] ?? ""));
    }
    return rows;
  }
  if (typeof diff !== "string" || !diff.length) return rows;
  let oldLine: number | undefined;
  let newLine: number | undefined;
  for (const line of diff.split("\n")) {
    const hunk = /^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/u.exec(line);
    if (hunk) { oldLine = Number(hunk[1]); newLine = Number(hunk[2]); continue; }
    if (/^(?:diff --git |index |--- |\+\+\+ |\\ No newline)/u.test(line)) continue;
    const numbered = /^([ +\-])\s*(\d*)[|│](.*)$/u.exec(line);
    if (numbered) {
      const mark = numbered[1] === "+" || numbered[1] === "-" ? numbered[1] : " ";
      push(mark, numbered[2] ?? "", numbered[2] ?? "", numbered[3] ?? "");
    } else if (/^[ +\-]/u.test(line)) {
      const mark = line[0] === "+" || line[0] === "-" ? line[0] : " ";
      push(mark, oldLine === undefined ? "" : String(oldLine), newLine === undefined ? "" : String(newLine), line.slice(1));
      if (mark !== "+" && oldLine !== undefined) oldLine++;
      if (mark !== "-" && newLine !== undefined) newLine++;
    } else if (line.length) push(" ", "", "", line);
  }
  return rows;
}

export function editDiffStats(diff: JsonValue | undefined): { readonly add: number; readonly del: number } {
  let add = 0;
  let del = 0;
  // The composer only needs counts; do not allocate display rows for every historical edit.
  if (Array.isArray(diff)) {
    for (const row of diff) {
      if (!Array.isArray(row)) continue;
      if (row[0] === "+") add++;
      if (row[0] === "-") del++;
    }
  } else if (typeof diff === "string") {
    for (const line of diff.split("\n")) {
      if (line.startsWith("+++ ") || line.startsWith("--- ")) continue;
      if (line.startsWith("+")) add++;
      if (line.startsWith("-")) del++;
    }
  }
  return { add, del };
}

export type AppliedEditFileResult = {
  readonly path: string;
  readonly fields: { readonly [key: string]: JsonValue };
};

export type AppliedEditResults = {
  readonly files: readonly AppliedEditFileResult[];
  readonly partial: boolean;
};

/** Presence (including an empty array) suppresses every legacy path/diff fallback. */
export function appliedEditResults(tool: ToolView): AppliedEditResults | undefined {
  const data = toolResultFields(tool);
  if (!Object.hasOwn(data, "perFileResults")) return undefined;
  const changes = extractChanges(tool);
  const files = changes.map(change => ({ path: change.file.path, fields: change.fields }));
  return { files, partial: changes.some(change => change.file.partial) };
}

export type CommandFileChange = {
  readonly kind: "write" | "edit";
  readonly path: string;
  readonly args: { readonly [key: string]: JsonValue };
  readonly fields: { readonly [key: string]: JsonValue };
  readonly operation: "create" | "update" | "delete";
  readonly toolCallId: string;
  readonly parentToolCallId?: string;
  readonly partial: boolean;
};

export type FileChange = {
  readonly kind: "edit" | "write" | "ast_edit";
  readonly file: ToolChangeSummary["files"][number];
  readonly args: ToolRecord;
  readonly fields: ToolRecord;
  readonly dispatchIndex?: number;
  readonly summaryOnly?: true;
  readonly source?: "Bash" | "Eval";
};

function normalizedPath(path: string) {
  return path.replaceAll("\\", "/").trim();
}

const cache = new WeakMap<ToolView, readonly FileChange[]>();

/** Only facts from this settled call may be combined. A deferred or otherwise
 * incomplete result can contribute its signed public summary, never input paths. */
function ownChanges(tool: ToolView): readonly FileChange[] {
  const { args, result, kind, restricted, isError } = normalizeToolEnvelope(tool);
  if (restricted || kind === "reject") return [];
  const source = kind === "bash" ? "Bash" : kind === "eval" ? "Eval" : undefined;
  const settled = tool.status === "succeeded" || tool.status === "failed";
  if (!source && !settled) return [];
  const summary = tool.result?.changesSummary;
  const unavailable = tool.result?.omissions?.data || tool.omittedFields?.some(field => field.location.part === "data");
  if (unavailable || (tool.result?.truncated && !tool.result.omissions && !summary)) {
    if (!summary || summary.state === "preview" || summary.state === "empty") return [];
    return summary.files.map(file => ({
      file, args: {}, fields: {}, summaryOnly: true,
      kind: file.replacements !== undefined ? "ast_edit" : file.op === "create" ? "write" : "edit",
      ...(source && { source }),
    }));
  }

  // Old clients represented an applied AST edit as individual before/after pairs.
  if (kind === "ast_edit" && result.applied !== false && !isError && Array.isArray(result.changes)) {
    return result.changes.flatMap((row): FileChange[] => {
      const fields = jsonRecord(row), path = jsonString(fields?.file);
      if (!fields || !path || fields.isError || fields.errorText || fields.displayErrorText || fields.before === fields.after) return [];
      const count = (value: JsonValue | undefined) => typeof value === "string" && value.length ? value.split("\n").length : 0;
      return [{ kind, file: { path: normalizedPath(path), op: "update", add: count(fields.after), del: count(fields.before) }, fields, args }];
    });
  }
  // Older projected fixtures have no result block at all. Never use this branch
  // when an authoritative (including empty) result is present.
  const evidence = !tool.result && tool.status === "succeeded" && (kind === "edit" || kind === "write") ? args : result;
  const details = source && !settled ? { ...evidence, toolCommands: undefined } : evidence;
  const confirmed = appliedToolChanges(kind, details, args, isError || !settled);
  return confirmed.map(change => {
    let fields = change.fields as ToolRecord;
    if (change.kind === "ast_edit") {
      const dispatch = change.dispatchIndex !== undefined && Array.isArray(result.toolCommands)
        ? jsonRecord(result.toolCommands[change.dispatchIndex]) : undefined;
      const details = jsonRecord(dispatch?.inner) ?? result;
      const displayContent = (jsonRecord(details.sourceResultDetails) ?? details).displayContent;
      if (displayContent) fields = { ...fields, displayContent };
    }
    return { ...change, args: change.args as ToolRecord, fields, ...(source && { source }) };
  });
}

export function extractChanges(tool: ToolView): readonly FileChange[] {
  const prior = cache.get(tool);
  if (prior) return prior;
  const changes = ownChanges(tool);
  cache.set(tool, changes);
  return changes;
}

/** The caller supplies a session-scoped list. Never persist an array index
 * between snapshots, since ToolCommandRecorder compacts the in-flight list. */
export function* segmentChanges(segments: readonly AssistantSegment[]) {
  const owners = new Map<string, ToolView>();
  for (const segment of segments) if (segment.type === "batch") {
    for (const tool of segment.tools) owners.set(toolOwnerKey(tool.itemId ?? "", tool.toolCallId), tool);
  }
  for (const tool of owners.values()) {
    const parent = tool.parentToolCallId && owners.get(toolOwnerKey(tool.itemId ?? "", tool.parentToolCallId));
    const covered = parent && extractChanges(parent);
    const recordedDispatch = parent && Array.isArray(toolResultFields(parent).toolCommands);
    for (const change of extractChanges(tool)) {
      if (recordedDispatch || (covered && covered.some(other => other.file.path === change.file.path))) continue;
      yield { tool, change };
    }
  }
}

export function hasIncompleteChanges(segments: readonly AssistantSegment[]): boolean {
  return segments.some(segment => segment.type === "batch" && segment.tools.some(tool => {
    if (tool.result?.changesSummary?.state === "incomplete") return true;
    const unknown = tool.result?.omissions?.data && !tool.result.changesSummary;
    return !!unknown && ["write", "edit", "ast_edit", "resolve"].includes(normalizeToolEnvelope(tool).kind);
  }));
}

export function commandFileChanges(tool: ToolView): readonly CommandFileChange[] {
  return extractChanges(tool).flatMap(change => {
    if (!change.source || change.kind === "ast_edit") return [];
    return [{
      kind: change.kind, path: change.file.path, args: change.args, fields: change.fields,
      operation: change.file.op === "move" ? "update" : change.file.op,
      toolCallId: tool.toolCallId, partial: !!change.file.partial,
      ...(tool.parentToolCallId && { parentToolCallId: tool.parentToolCallId }),
    }];
  });
}

export function toolDiffStats(tool: ToolView) {
  let add = 0, del = 0;
  for (const { file } of extractChanges(tool)) {
    add += file.add ?? 0;
    del += file.del ?? 0;
  }
  return { add, del };
}
