import { lineAnchor, referenceLocation } from "../files/references";
import { type FileTypeId, fileTypeOf, iconNameFor, isSensitive } from "../explorer-types";
import { type IconName } from "../icons";
import { type ToolView, jsonRecord, jsonString } from "./conversationViewModel";
import { appliedEditResults } from "./tools/extractChanges";
import { isPlanProposeTool } from "./planExtraction";
import { jsonNumber } from "./tools/values";
import { toolKind } from "./tools/registry";
import { toolArguments, toolResultFields } from "./tools/envelope";

export function fileBase(path: string): string {
  const index = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return index >= 0 ? path.slice(index + 1) : path;
}

export function splitDisplayPath(path: string): { readonly name: string; readonly dir: string } {
  const normalized = path.replaceAll("\\", "/");
  const index = normalized.lastIndexOf("/");
  if (index < 0) return { name: normalized, dir: "" };
  return { name: normalized.slice(index + 1), dir: `${normalized.slice(0, index)}/` };
}

export type FileIconMeta = {
  readonly path: string;
  readonly name: string;
  readonly icon: IconName;
  readonly ftype: FileTypeId | null;
  readonly secret: boolean;
  readonly isDirectory?: boolean;
};

const HASHLINE_TAG_RE = /#[0-9A-Fa-f]{4}$/;

const LINE_ANCHOR_RE = lineAnchor;

const READ_SELECTOR_RE = /^(?:raw|conflicts|img|(?:-\d+|\d+(?:[-+:]\d+)?)(?:,:?(?:-\d+|\d+(?:[-+:]\d+)?))*)$/i;

const NON_FILE_SCHEME_RE = /^(?:https?|mailto|data|javascript|ws|wss|proc|agent|omp|out|xd|cfg|issue|pr|mcp|artifact|history):/i;

const APPLY_PATCH_DETECT_RE = /^[ \t]*\*{3}[ \t]+(?:Add|Update|Delete|Edit)[ \t]+File:/im;

const APPLY_PATCH_FILE_RE = /^[ \t]*\*{3}[ \t]+(?:Add|Update|Delete|Edit)[ \t]+File:[ \t]*(.+)$/i;

const APPLY_PATCH_MOVE_RE = /^[ \t]*\*{3}[ \t]+Move[ \t]+to:[ \t]*(.+)$/i;

const MULTI_FILE_COUNT_RE = /\s+\(\+\d+\)$/;

function unwrapQuotes(value: string): string {
  if (value.length >= 2) {
    const first = value[0];
    const last = value[value.length - 1];
    if ((first === "\"" || first === "'") && first === last) return value.slice(1, -1).trim();
  }
  return value;
}

export function stripFileSelector(rawPath: string): string {
  let base = unwrapQuotes(rawPath.trim())
    .replace(HASHLINE_TAG_RE, "")
    .replace(LINE_ANCHOR_RE, "");
  base = unwrapQuotes(base);
  const schemeIndex = base.indexOf("://");
  const minColon = schemeIndex >= 0 ? schemeIndex + 3 : 1;
  for (let pass = 0; pass < 2; pass += 1) {
    const colon = base.lastIndexOf(":");
    if (colon < minColon) break;
    if (colon === 1 && /^[A-Za-z]:/.test(base)) break;
    const candidate = base.slice(colon + 1);
    if (!READ_SELECTOR_RE.test(candidate)) break;
    base = base.slice(0, colon);
  }
  return base;
}

export function extractEditInputPaths(input: string): {
  readonly display: string;
  readonly primaryPath: string;
  readonly paths: readonly string[];
} | undefined {
  const stripped = input.startsWith("\uFEFF") ? input.slice(1) : input;
  const entries: Array<{ source: string; target: string }> = [];
  let current: { source: string; target: string } | undefined;
  if (APPLY_PATCH_DETECT_RE.test(stripped)) {
    for (const rawLine of stripped.split("\n")) {
      const line = rawLine.replace(/\r$/, "");
      const fileMatch = APPLY_PATCH_FILE_RE.exec(line);
      if (fileMatch) {
        const path = stripFileSelector(fileMatch[1]!);
        if (path && !path.includes("\0")) {
          current = { source: path, target: path };
          entries.push(current);
        }
        continue;
      }
      const moveMatch = APPLY_PATCH_MOVE_RE.exec(line);
      if (moveMatch && current) {
        const dest = stripFileSelector(moveMatch[1]!);
        if (dest && !dest.includes("\0")) current.target = dest;
      }
    }
  } else {
    for (const rawLine of stripped.split("\n")) {
      const line = rawLine.replace(/\r$/, "").trimEnd();
      if (line.startsWith("[")) {
        const body = (line.endsWith("]") ? line.slice(1, -1) : line.slice(1)).trim();
        if (body && !/[\0\r\n{}]/.test(body)) {
          const path = stripFileSelector(body);
          if (path) {
            current = { source: path, target: path };
            entries.push(current);
          }
        }
        continue;
      }
      if (!current) continue;
      const trimmed = line.trim();
      if (trimmed.startsWith("MV ")) {
        const dest = stripFileSelector(trimmed.slice(3));
        if (dest && !dest.includes("\0")) current.target = dest;
      }
    }
  }
  if (entries.length === 0) return undefined;
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    if (!seen.has(entry.target)) {
      seen.add(entry.target);
      unique.push(entry.target);
    }
  }
  const first = entries[0]!;
  const primaryPath = first.target;
  const display = unique.length > 1
    ? `${primaryPath} (+${unique.length - 1})`
    : first.source !== first.target
      ? `${first.source} → ${first.target}`
      : primaryPath;
  return { display, primaryPath, paths: unique };
}

export function editTargetSummary(tool: ToolView): {
  readonly display: string;
  readonly primaryPath: string;
  readonly allPaths: readonly string[];
} | undefined {
  const applied = appliedEditResults(tool);
  if (applied !== undefined && applied.files.length > 0) {
    const first = applied.files[0]!;
    const unique = [...new Set(applied.files.map((file) => file.path))];
    const source = jsonString(first.fields.sourcePath);
    const display = unique.length > 1
      ? `${first.path} (+${unique.length - 1})`
      : source && source !== first.path
        ? `${source} → ${first.path}`
        : first.path;
    return { display, primaryPath: first.path, allPaths: unique };
  }
  const result = toolResultFields(tool);
  const fields = toolArguments(tool);
  const move = jsonString(result.move) ?? jsonString(fields.move) ?? jsonString(fields.rename);
  const rawPath = jsonString(result.path)
    ?? jsonString(result.resolvedPath)
    ?? jsonString(fields.path)
    ?? jsonString(fields.file_path)
    ?? jsonString(fields.resolvedPath)
    ?? jsonString(fields.target);
  if (rawPath) {
    if (rawPath.includes(" → ")) {
      const primaryPath = rawPath.split(" → ").at(-1)!.trim();
      return { display: rawPath, primaryPath, allPaths: [primaryPath] };
    }
    if (move && move !== rawPath) {
      return { display: `${rawPath} → ${move}`, primaryPath: move, allPaths: [move] };
    }
    return { display: rawPath, primaryPath: rawPath, allPaths: [rawPath] };
  }
  if (Array.isArray(fields.edits)) {
    const editPaths: string[] = [];
    for (const entry of fields.edits) {
      const rec = jsonRecord(entry);
      const candidate = jsonString(rec?.rename) ?? jsonString(rec?.move) ?? jsonString(rec?.path);
      if (candidate && !editPaths.includes(candidate)) editPaths.push(candidate);
    }
    if (editPaths.length > 0) {
      const primaryPath = editPaths[0]!;
      const display = editPaths.length > 1 ? `${primaryPath} (+${editPaths.length - 1})` : primaryPath;
      return { display, primaryPath, allPaths: editPaths };
    }
  }
  const input = jsonString(fields.input) ?? jsonString(fields._input);
  if (input) {
    const extracted = extractEditInputPaths(input);
    if (extracted) {
      return { display: extracted.display, primaryPath: extracted.primaryPath, allPaths: extracted.paths };
    }
  }
  return undefined;
}

function stripFileScheme(value: string): string | undefined {
  if (NON_FILE_SCHEME_RE.test(value)) return undefined;
  if (/^file:\/\//i.test(value)) {
    const rest = value.replace(/^file:\/\/(?:localhost)?/i, "");
    try { return decodeURIComponent(rest); } catch { return rest; }
  }
  if (/^ssh:\/\//i.test(value)) {
    const match = /^ssh:\/\/[^/]+(\/.+)$/i.exec(value);
    return match ? match[1] : undefined;
  }
  if (/^(?:local|skill):\/\//i.test(value)) {
    const rest = value.replace(/^(?:local|skill):\/\//i, "");
    return rest || undefined;
  }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return undefined;
  return value;
}

export function resolveFileIconMeta(
  rawPath: string,
  options?: { readonly allowBareName?: boolean; readonly allowDirectory?: boolean },
): FileIconMeta | undefined {
  const trimmed = rawPath.trim();
  if (!trimmed || /[\r\n\0]/.test(trimmed)) return undefined;
  const arrowRight = trimmed.includes(" → ") ? trimmed.split(" → ").at(-1)!.trim() : trimmed;
  const withoutCount = arrowRight.replace(MULTI_FILE_COUNT_RE, "").trim();
  const unschemed = stripFileScheme(withoutCount);
  if (!unschemed) return undefined;
  const cleaned = stripFileSelector(unschemed);
  if (!cleaned || /[*?]/.test(cleaned)) return undefined;
  if (/[\\/]$/.test(cleaned)) {
    if (options?.allowDirectory !== true) return undefined;
    const dirName = fileBase(cleaned.replace(/[\\/]+$/, "")) || cleaned;
    return { path: cleaned, name: dirName, icon: "folder", ftype: null, secret: false, isDirectory: true };
  }
  const name = fileBase(cleaned);
  if (!name || name === "." || name === "..") return undefined;
  const ftype = fileTypeOf(name);
  const secret = isSensitive(name);
  const hasSeparator = cleaned.includes("/") || cleaned.includes("\\");
  if (!hasSeparator) {
    if (/\s/.test(name)) return undefined;
    if (options?.allowBareName === false && ftype === null && !secret && !/\.[A-Za-z0-9]{1,10}$/.test(name)) {
      return undefined;
    }
  }
  return { path: cleaned, name, icon: iconNameFor(ftype, name), ftype, secret };
}

function isVirtualNonDiskScheme(rawPath: string): boolean {
  const trimmed = rawPath.trim();
  const arrowRight = trimmed.includes(" → ") ? trimmed.split(" → ").at(-1)!.trim() : trimmed;
  const withoutCount = arrowRight.replace(MULTI_FILE_COUNT_RE, "").trim();
  if (/^file:\/\//i.test(withoutCount)) return false;
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(withoutCount) || NON_FILE_SCHEME_RE.test(withoutCount);
}

export function extractFileLineNumber(rawPath: string): number | undefined {
  const trimmed = unwrapQuotes(rawPath.trim()).replace(HASHLINE_TAG_RE, "");
  const location = referenceLocation(trimmed);
  if (location) return location.line >= 1 ? location.line : undefined;
  const base = trimmed.replace(LINE_ANCHOR_RE, "");
  const schemeIndex = base.indexOf("://");
  const minColon = schemeIndex >= 0 ? schemeIndex + 3 : 1;
  let candidate = base;
  let line: number | undefined;
  for (let pass = 0; pass < 2; pass += 1) {
    const colon = candidate.lastIndexOf(":");
    if (colon < minColon) break;
    if (colon === 1 && /^[A-Za-z]:/.test(candidate)) break;
    const part = candidate.slice(colon + 1);
    if (!READ_SELECTOR_RE.test(part)) break;
    const match = /^(\d+)(?:[-+:]\d+)?/.exec(part);
    if (match) {
      const value = Number(match[1]);
      if (Number.isInteger(value) && value >= 1) line = value;
    }
    candidate = candidate.slice(0, colon);
  }
  return line;
}

export function openableToolFilePath(
  rawPath: string | undefined,
  options?: { readonly allowBareName?: boolean; readonly allowDirectory?: boolean },
): string | undefined {
  if (rawPath === undefined || isVirtualNonDiskScheme(rawPath)) return undefined;
  const meta = resolveFileIconMeta(rawPath, options);
  return meta?.path;
}

export type ToolHeaderFileTarget = {
  readonly meta: FileIconMeta;
  readonly openablePath: string | undefined;
  readonly line?: number;
  readonly column?: number;
  readonly endLine?: number;
  readonly endColumn?: number;
};

export function toolHeaderFileTarget(tool: ToolView): ToolHeaderFileTarget | undefined {
  if ((tool.result?.toolProjection ?? tool.toolProjection)?.startsWith("mcp-")) return;
  const kind = toolKind(tool);
  const fields = toolArguments(tool);
  const result = toolResultFields(tool);
  let candidate: string | undefined;
  let allowBareName = false;
  let fallbackLine: number | undefined;
  if (kind === "read") {
    candidate = jsonString(result.resolvedPath ?? fields.resolvedPath) ?? jsonString(result.path ?? fields.path) ?? jsonString(fields.file_path) ?? jsonString(fields.target);
    allowBareName = true;
    const rawLine = jsonNumber(fields.offset) ?? jsonNumber(fields.startLine) ?? jsonNumber(jsonRecord(result.displayContent ?? fields.displayContent)?.startLine);
    if (rawLine !== undefined && Number.isInteger(rawLine) && rawLine >= 1) fallbackLine = rawLine;
  } else if (kind === "write") {
    if (result.touchesNoFiles === true || fields.touchesNoFiles === true || isPlanProposeTool(tool)) return undefined;
    candidate = jsonString(result.resolvedPath ?? fields.resolvedPath) ?? jsonString(result.path ?? fields.path) ?? jsonString(fields.file_path) ?? jsonString(fields.target);
    allowBareName = true;
  } else if (kind === "edit") {
    candidate = editTargetSummary(tool)?.primaryPath;
    allowBareName = true;
  } else if (kind === "ast_edit") {
    candidate = jsonString(fields.path ?? fields.target ?? result.path);
    allowBareName = false;
  } else if (kind === "inspect_image" || kind === "generate_image" || kind === "tts") {
    candidate = jsonString(fields.path) ?? jsonString(fields.output_path) ?? jsonString(fields.target);
    allowBareName = false;
  } else if (kind === "lsp") {
    const target = jsonString(fields.target);
    candidate = jsonString(fields.file)
      ?? jsonString(jsonRecord(result.request ?? fields.request)?.file)
      ?? (target?.includes(" · ") ? target.split(" · ").at(-1) : target);
    allowBareName = false;
    const rawLine = jsonNumber(fields.line) ?? jsonNumber(jsonRecord(result.request ?? fields.request)?.line);
    if (rawLine !== undefined && Number.isInteger(rawLine) && rawLine >= 1) fallbackLine = rawLine;
  } else {
    return undefined;
  }
  if (!candidate) return undefined;
  const meta = resolveFileIconMeta(candidate, { allowBareName });
  if (!meta) return undefined;
  const openablePath = isVirtualNonDiskScheme(candidate) ? undefined : meta.path;
  const location = referenceLocation(unwrapQuotes(candidate.trim()).replace(HASHLINE_TAG_RE, "").replace(/:(?:raw|conflicts|img)$/i, ""));
  const line = extractFileLineNumber(candidate) ?? fallbackLine;
  return {
    meta,
    openablePath,
    ...location,
    ...(line === undefined ? {} : { line }),
  };
}

export function toolHeaderFileMeta(tool: ToolView): FileIconMeta | undefined {
  return toolHeaderFileTarget(tool)?.meta;
}

export function toolFilePath(tool: ToolView): string | undefined {
  const result = toolResultFields(tool);
  const fields = toolArguments(tool);
  return jsonString(result.move) ?? jsonString(result.path) ?? jsonString(result.resolvedPath)
    ?? jsonString(fields.path) ?? jsonString(fields.resolvedPath) ?? jsonString(fields.target);
}
