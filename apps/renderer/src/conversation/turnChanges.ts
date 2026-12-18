import type { AssistantSegment, TimelineRow } from "./conversationViewModel";
import type { TreeGitStatus } from "../git/treeStatus";
import { segmentChanges } from "./tools/extractChanges";
import { splitDisplayPath } from "./filePathMeta";

export type FileEditKind = "write" | "edit" | "ast_edit";

export type TurnFileChange = {
  readonly path: string;
  readonly sourcePath?: string;
  readonly name: string;
  readonly dir: string;
  readonly add: number;
  readonly del: number;
  readonly status?: TreeGitStatus;
  readonly note?: string;
  /** This file is confirmed applied, but another part of its tool call was rejected. */
  readonly partial?: boolean;
  readonly replacements?: number;
  readonly linesUnknown?: true;
};

export const CHANGE_NOTE: Readonly<Record<FileEditKind, string>> = {
  write: "Write",
  edit: "Edit",
  ast_edit: "AST Edit",
};

function changeStatus(add: number, del: number, kinds: readonly FileEditKind[]): TreeGitStatus {
  const writeOnly = kinds.length > 0 && kinds.every((kind) => kind === "write");
  if (writeOnly && del === 0) return "added";
  if (add === 0 && del > 0) return "deleted";
  return "modified";
}

function changeNote(kinds: readonly FileEditKind[]): string | undefined {
  const last = kinds.at(-1);
  return last === undefined ? undefined : CHANGE_NOTE[last];
}

type FileChangeAcc = {
  add: number; del: number; kinds: FileEditKind[]; partial?: boolean;
  status?: TreeGitStatus; sourcePath?: string; replacements?: number; linesUnknown?: true;
};

export function collectTurnFileChanges(segments: readonly AssistantSegment[]): TurnFileChange[] {
  const files = new Map<string, FileChangeAcc>();
  for (const { change: { file, kind } } of segmentChanges(segments)) {
    const { path, op } = file;
    if (!path || /^(?:cfg|proc|local|omp|attachment|conflict):/iu.test(path) ||
        /\.(?:sqlite3?|db)\//iu.test(path) || path.includes(" → ") || /^[a-z][a-z0-9+.-]*:\/\//iu.test(path)) continue;
    const current: FileChangeAcc = files.get(path) ?? { add: 0, del: 0, kinds: [] };
    current.add += file.add ?? 0;
    current.del += file.del ?? 0;
    current.kinds.push(kind);
    if (file.partial) current.partial = true;
    if (file.replacements !== undefined) current.replacements = (current.replacements ?? 0) + file.replacements;
    if (file.add === undefined || file.del === undefined) current.linesUnknown = true;
    if (op === "move" && file.sourcePath) current.sourcePath = file.sourcePath;
    current.status = op === "create" ? "added" : op === "delete" ? "deleted"
      : op === "move" || current.status === "renamed" ? "renamed" : "modified";
    files.set(path, current);
  }
  const changes: TurnFileChange[] = [];
  for (const [path, stats] of files) {
    const display = splitDisplayPath(path);
    const note = changeNote(stats.kinds);
    changes.push({
      path,
      name: display.name,
      ...(stats.sourcePath && stats.status === "renamed" && { sourcePath: stats.sourcePath }),
      dir: display.dir,
      add: stats.add,
      del: stats.del,
      status: stats.status ?? changeStatus(stats.add, stats.del, stats.kinds),
      ...(note === undefined ? {} : { note }),
      ...(stats.partial ? { partial: true } : {}),
      ...(stats.replacements !== undefined && { replacements: stats.replacements }),
      ...(stats.linesUnknown && { linesUnknown: true }),
    });
  }
  return changes;
}

export function hasAssistantText(segments: readonly AssistantSegment[]): boolean {
  return segments.some((segment) => segment.type === "text" && segment.text.trim().length > 0);
}

/* ---------- 会话级变更（右侧 Changes 页签） ---------- */

/** 本轮首尾两条 assistant 行之间的闭区间。 */
type SessionChangeTurnRange = {
  readonly start: number;
  readonly end: number;
  readonly turnId: string | undefined;
};

export const SESSION_CHANGE_LAST_ID = "last";

export const SESSION_CHANGE_SESSION_ID = "session";

export type SessionChangeTurnKind = "last" | "turn" | "session";

export type SessionChangeTurn = {
  readonly id: string;
  readonly kind: SessionChangeTurnKind;
  readonly label: string;
  readonly files: readonly TurnFileChange[];
};

export type SessionChangeScope = {
  readonly id: string;
  readonly kind: SessionChangeTurnKind;
  readonly label: string;
  readonly files: readonly TurnFileChange[];
  readonly segments: readonly AssistantSegment[];
};

export function isChangeTurnBoundary(row: TimelineRow, turnId: string | undefined): boolean {
  return row.type === "resetBoundary" || (
    row.type === "user" && row.pending === undefined && (turnId === undefined || row.turnId !== turnId)
  );
}

/** 压缩提示可以出现在同一轮中。旧记录没有 turnId 时，沿用用户消息和重置边界。 */
export function sessionChangeTurnRanges(rows: readonly TimelineRow[]): readonly SessionChangeTurnRange[] {
  const ranges: SessionChangeTurnRange[] = [];
  let start = -1;
  let end = -1;
  let turnId: string | undefined;
  const flush = () => {
    if (start >= 0) ranges.push({ start, end, turnId });
    start = -1;
    turnId = undefined;
  };
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]!;
    if (row.type !== "assistant") {
      if (isChangeTurnBoundary(row, turnId)) flush();
      continue;
    }
    if (row.turnId !== undefined && turnId !== undefined && row.turnId !== turnId) flush();
    if (start < 0) start = index;
    end = index;
    turnId ??= row.turnId;
  }
  flush();
  return ranges;
}

function rangeTurnId(rows: readonly TimelineRow[], range: SessionChangeTurnRange): string {
  const row = rows[range.end];
  return row?.type === "assistant" ? row.itemId : `turn:${range.start}-${range.end}`;
}

/** 与 `listSessionChangeTurns` 同一套 id：最后一段为 last，其余为该段末行 itemId。 */
export function sessionChangeTurnIdForRange(
  rows: readonly TimelineRow[],
  range: SessionChangeTurnRange,
  ranges: readonly SessionChangeTurnRange[] = sessionChangeTurnRanges(rows),
): string {
  const last = ranges[ranges.length - 1];
  if (last !== undefined && last.start === range.start && last.end === range.end) {
    return SESSION_CHANGE_LAST_ID;
  }
  return rangeTurnId(rows, range);
}

export function filesInRange(rows: readonly TimelineRow[], range: SessionChangeTurnRange): TurnFileChange[] {
  return collectTurnFileChanges(segmentsInRange(rows, range));
}

function segmentsInRange(rows: readonly TimelineRow[], range: SessionChangeTurnRange): readonly AssistantSegment[] {
  const segments: AssistantSegment[] = [];
  for (let i = range.start; i <= range.end; i += 1) {
    const row = rows[i];
    if (row?.type === "assistant") segments.push(...row.segments);
  }
  return segments;
}

export function allAssistantSegments(rows: readonly TimelineRow[]): readonly AssistantSegment[] {
  const segments: AssistantSegment[] = [];
  for (const row of rows) {
    if (row.type === "assistant") segments.push(...row.segments);
  }
  return segments;
}

function changePathMatches(path: string, focus: string): boolean {
  const value = path.replaceAll("\\", "/");
  const normalized = focus.replaceAll("\\", "/");
  return value === normalized || value.endsWith(`/${normalized}`) || normalized.endsWith(`/${value}`);
}

/** 轮次菜单：最近一轮（跟随最新段）+ 有改动的历史轮 + 本会话。 */
export function listSessionChangeTurns(rows: readonly TimelineRow[], zh = false): SessionChangeTurn[] {
  const ranges = sessionChangeTurnRanges(rows);
  const last = ranges[ranges.length - 1];
  const items: SessionChangeTurn[] = [{
    id: SESSION_CHANGE_LAST_ID,
    kind: "last",
    label: zh ? "最近一轮" : "Latest turn",
    files: last === undefined ? [] : filesInRange(rows, last),
  }];
  let historyIndex = 0;
  for (let index = 0; index < ranges.length - 1; index += 1) {
    const range = ranges[index]!;
    const files = filesInRange(rows, range);
    if (files.length === 0) continue;
    historyIndex += 1;
    items.push({
      id: rangeTurnId(rows, range),
      kind: "turn",
      label: zh ? `第 ${historyIndex} 轮` : `Turn ${historyIndex}`,
      files,
    });
  }
  items.push({
    id: SESSION_CHANGE_SESSION_ID,
    kind: "session",
    label: zh ? "本会话" : "This session",
    files: collectTurnFileChanges(allAssistantSegments(rows)),
  });
  return items;
}

/** 选中轮次的文件清单与 patch 段。未知 id 回退到最近一轮。 */
export function sessionChangeScope(rows: readonly TimelineRow[], turnId: string, zh = false): SessionChangeScope {
  if (turnId === SESSION_CHANGE_SESSION_ID) {
    const segments = allAssistantSegments(rows);
    return {
      id: SESSION_CHANGE_SESSION_ID,
      kind: "session",
      label: zh ? "本会话" : "This session",
      files: collectTurnFileChanges(segments),
      segments,
    };
  }
  const ranges = sessionChangeTurnRanges(rows);
  if (turnId !== SESSION_CHANGE_LAST_ID) {
    let historyIndex = 0;
    for (let index = 0; index < ranges.length - 1; index += 1) {
      const range = ranges[index]!;
      const files = filesInRange(rows, range);
      if (files.length === 0) continue;
      historyIndex += 1;
      if (rangeTurnId(rows, range) !== turnId) continue;
      return {
        id: turnId,
        kind: "turn",
        label: zh ? `第 ${historyIndex} 轮` : `Turn ${historyIndex}`,
        files,
        segments: segmentsInRange(rows, range),
      };
    }
  }
  const last = ranges[ranges.length - 1];
  return {
    id: SESSION_CHANGE_LAST_ID,
    kind: "last",
    label: zh ? "最近一轮" : "Latest turn",
    files: last === undefined ? [] : filesInRange(rows, last),
    segments: last === undefined ? [] : segmentsInRange(rows, last),
  };
}

/** 从后往前找改过该路径的一轮；最后一段用 last id，便于跟随新 turn。 */
export function sessionChangeTurnIdForPath(rows: readonly TimelineRow[], path: string): string | undefined {
  const ranges = sessionChangeTurnRanges(rows);
  for (let index = ranges.length - 1; index >= 0; index -= 1) {
    const range = ranges[index]!;
    if (!filesInRange(rows, range).some((file) => changePathMatches(file.path, path))) continue;
    return index === ranges.length - 1 ? SESSION_CHANGE_LAST_ID : rangeTurnId(rows, range);
  }
  return undefined;
}
