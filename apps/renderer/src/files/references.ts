import { isSystemFilePath } from "@omp-studio/client-contract";
import { fileKind, extension } from "./formats";
import { basename } from "../languages/resolve";

// Plain inline code is often an API name. This intentionally covers only high-confidence suffixes.
const inlineSuffixes = new Set((
  "ts tsx mts cts js jsx mjs cjs json jsonc json5 yaml yml toml ini md mdx markdown py rs go java kt swift " +
  "c h cpp hpp cs cc cxx hxx hh rb php sh bash zsh ps1 bat cmd sql html htm css scss less xml vue svelte " +
  "txt log lock env conf lua zig cmake m dart ex exs fs fsx hs scala pl r jl groovy graphql gql"
).split(" "));
export function hasKnownFileExtension(path: string) {
  const name = basename(path);
  return name.includes(".") && (inlineSuffixes.has(extension(name)) || fileKind(name) !== "text");
}

/** Coordinates are 1-based and inclusive. Offsets passed to CodeMirror are half-open. */
export interface FileReference { path: string; line?: number; column?: number; endLine?: number; endColumn?: number; fragment?: string }
export const lineAnchor = /#L(\d+)(?:C(\d+))?(?:-L?(\d+)(?:C(\d+))?)?$/i;
const colonAnchor = /:(\d+)(?::(\d+))?(?:-(\d+)(?::(\d+))?)?$/;
export function referenceLocation(raw: string) {
  const match = lineAnchor.exec(raw) ?? colonAnchor.exec(raw);
  if (!match) return;
  return {
    line: Number(match[1]), ...(match[2] && { column: Number(match[2]) }),
    ...(match[3] && { endLine: Number(match[3]) }), ...(match[4] && { endColumn: Number(match[4]) }),
  };
}
export function editorRange(doc: import("@codemirror/state").Text, reference: {
  line?: number | undefined; column?: number | undefined; endLine?: number | undefined; endColumn?: number | undefined;
}) {
  const { line, column = 1, endLine, endColumn } = reference;
  if (!line || !Number.isSafeInteger(line) || line < 1 || line > doc.lines) return;
  const start = doc.line(line);
  if (!Number.isSafeInteger(column) || column < 1 || column > start.length + 1) return;
  const anchor = start.from + column - 1;
  if (endLine === undefined) return { anchor };
  if (!Number.isSafeInteger(endLine) || endLine < line || endLine > doc.lines) return;
  const end = doc.line(endLine);
  if (endColumn !== undefined && (!Number.isSafeInteger(endColumn) || endColumn < 1 || endColumn > end.length ||
    (endLine === line && endColumn < column))) return;
  const head = endColumn === undefined ? end.to : end.from + endColumn;
  return { anchor, head };
}

function decodeUriPath(value: string): string {
  try { return decodeURIComponent(value); } catch { return value; }
}

function decodeFileUrlPath(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol.toLowerCase() !== "file:") return null;
    const decoded = decodeURIComponent(parsed.pathname);
    if (parsed.hostname && parsed.hostname.toLowerCase() !== "localhost") {
      return `//${parsed.hostname}${decoded}`;
    }
    return /^\/[A-Za-z]:\//.test(decoded) ? decoded.slice(1) : decoded;
  } catch {
    const fallback = decodeUriPath(rawUrl.replace(/^file:(?:\/\/(?:localhost)?)?/i, "").replace(/[?#].*$/, ""));
    return /^\/[A-Za-z]:[\\/]/.test(fallback) ? fallback.slice(1) : fallback || null;
  }
}

function splitPathRoot(slashPath: string): { root: string; rest: string } {
  const unc = /^\/\/[^/]+\/[^/]+(?:\/|$)/.exec(slashPath);
  if (unc) return { root: unc[0].endsWith("/") ? unc[0] : `${unc[0]}/`, rest: slashPath.slice(unc[0].length) };
  const winSlash = /^\/([A-Za-z]:\/)/.exec(slashPath);
  if (winSlash) return { root: `/${winSlash[1]}`, rest: slashPath.slice(winSlash[0].length) };
  const win = /^[A-Za-z]:\//.exec(slashPath);
  if (win) return { root: win[0], rest: slashPath.slice(win[0].length) };
  if (slashPath.startsWith("/")) return { root: "/", rest: slashPath.slice(1) };
  return { root: "", rest: slashPath };
}

function reduceSegments(segments: readonly string[], rooted: boolean): string[] {
  const stack: string[] = [];
  for (const part of segments) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (stack.length > 0 && stack[stack.length - 1] !== "..") stack.pop();
      else if (!rooted) stack.push("..");
      continue;
    }
    stack.push(part);
  }
  return stack;
}

export function normalizeFileIdentityPath(value: string): string {
  let text = value.trim();
  if (/^file:/i.test(text)) text = decodeFileUrlPath(text) ?? text;
  const slash = text.replaceAll("\\", "/");
  const { root, rest } = splitPathRoot(slash);
  const canonicalRoot = /^\/[A-Za-z]:\/$/.test(root)
    ? `${root[1]!.toUpperCase()}:/`
    : /^[A-Za-z]:\/$/.test(root)
      ? `${root[0]!.toUpperCase()}:/`
      : root;
  const reduced = reduceSegments(rest.split("/"), canonicalRoot.length > 0).join("/");
  return canonicalRoot ? `${canonicalRoot}${reduced}` : reduced || ".";
}

export function parseFileReference(value: string, explicitLink = false): FileReference | null {
  let text = value.trim();
  const quoted = !explicitLink && /^(".*"|'.*')$/s.test(text);
  if (quoted) text = text.slice(1, -1);
  if (!text || /^[#?]/.test(text) || explicitLink && text.startsWith("//")) return null;
  let fragment: string | undefined;
  let location: ReturnType<typeof referenceLocation>;
  if (explicitLink) {
    const hash = text.indexOf("#");
    if (hash >= 0) {
      const section = text.slice(hash + 1);
      location = lineAnchor.test("#" + section) ? referenceLocation("#" + section) : undefined;
      if (!location && section) fragment = decodeUriPath(section);
      text = text.slice(0, hash);
    }
    text = text.split("?")[0]!;
  } else {
    const hashLocation = lineAnchor.exec(text);
    if (hashLocation) { location = referenceLocation(text); text = text.slice(0, hashLocation.index); }
  }
  if (!location) {
    const colonLocation = colonAnchor.exec(text);
    if (colonLocation) { location = referenceLocation(text); text = text.slice(0, colonLocation.index); }
  }
  let path = text;
  if (/^file:/i.test(path)) {
    const decodedUrl = decodeFileUrlPath(path);
    if (!decodedUrl) return null;
    path = decodedUrl;
  } else if (explicitLink) path = decodeUriPath(path);
  if (!path || /^(?:https?:|mailto:|data:|javascript:|tel:)/i.test(path)) return null;
  if (/^[a-z][\w+.-]*:/i.test(path) && !/^[a-z]:[\\/]/i.test(path)) return null;
  if (!explicitLink && /[\n\r<>{}=|;`]/.test(path)) return null;
  if (!explicitLink && !/[/\\]/.test(path)) {
    if (!/^[\p{L}\p{N}_ .@+%~-]+$/u.test(path)) return null;
    if (!quoted && path.includes(" ") && !hasKnownFileExtension(path)) return null;
  }
  return { path, ...location, ...(fragment ? { fragment } : {}) };
}
/** Inline code is often an API name. Explicit Markdown destinations bypass this filter. */
export function isLikelyInlineFileReference(raw: string): boolean {
  if (raw.length > 4096 || /[\r\n]/.test(raw)) return false;
  const reference = parseFileReference(raw);
  if (!reference) return false;
  const { path, line } = reference;
  if (line !== undefined || hasKnownFileExtension(path)) return true;
  if (/^(?:\.env(?:\.[\w-]+)*|\.gitignore|\.gitattributes|\.dockerignore|\.npmrc|\.editorconfig|[Mm]akefile|Dockerfile|LICENSE|README|CHANGELOG)$/.test(path)) return true;
  if (/^(?:[a-z]:[\\/]|\.{1,2}[\\/]|~[\\/]|[\\/])/i.test(path)) return true;
  return /[\\/]/.test(path) && !/[\s()*?]/.test(path) && !/^[A-Z\d]+\/[A-Z\d]+\//.test(path);
}

export function relativeFileReference(base: string, path: string): string {
  if (/^file:/i.test(path)) {
    const decoded = decodeFileUrlPath(path);
    if (decoded) path = decoded;
  }
  if (isSystemFilePath(path)) {
    // Keep home-relative segments for the Host to resolve after expanding ~.
    if (path.startsWith("~")) return path;
    if (!/(?:^|[/\\])\.\.?(?:[/\\]|$)/.test(path)) return path;
    const { root, rest } = splitPathRoot(path.replaceAll("\\", "/"));
    return `${root}${reduceSegments(rest.split("/"), root.length > 0).join("/")}`;
  }
  const { root, rest: baseRest } = splitPathRoot(base.replaceAll("\\", "/"));
  const baseDir = baseRest.split("/").slice(0, -1);
  const combined = reduceSegments([...baseDir, ...path.replaceAll("\\", "/").split("/")], root.length > 0);
  return `${root}${combined.join("/")}`;
}
