export type MergeRequestLink =
  | { kind: "list"; project?: string }
  | { kind: "detail"; project?: string; iid: number }
  | { kind: "diff"; project?: string; iid: number; file?: number | "all" };

/** Keep the full pathname. WHATWG URL parsing can coerce a numeric authority or normalize away path segments. */
export function parseMergeRequestLink(uri: string): MergeRequestLink | undefined {
  if (!/^mr:\/\//iu.test(uri) || /[\u0000-\u0020\\<>"']/u.test(uri)) return undefined;
  const path = uri.slice(5).split(/[?#]/u, 1)[0]!;
  if (!path) return { kind: "list" };
  const segments = path.split("/");
  const first = segments[0]!;
  if (!/^[a-z0-9_.-]+(?::\d+)?$/iu.test(first) || first === "." || first === ".." ||
      segments.slice(1).some(segment => !/^[a-z0-9_][a-z0-9_.-]*$/iu.test(segment))) return undefined;
  const iidOf = (value: string | undefined): number | undefined => {
    const number = Number(value);
    return value && /^\d+$/u.test(value) && Number.isSafeInteger(number) && number > 0 ? number : undefined;
  };
  const diffAt = segments.at(-1) === "diff" && iidOf(segments.at(-2)) ? segments.length - 1
    : segments.at(-2) === "diff" && iidOf(segments.at(-3)) ? segments.length - 2 : -1;
  if (diffAt >= 1) {
    const suffix = segments[diffAt + 1];
    const file = suffix === "all" ? "all" : iidOf(suffix);
    if (suffix && file === undefined) return undefined;
    const project = segments.slice(0, diffAt - 1).join("/");
    if (project && !project.includes("/")) return undefined;
    return { kind: "diff", iid: iidOf(segments[diffAt - 1])!, ...(project ? { project } : {}), ...(file === undefined ? {} : { file }) };
  }
  const iid = iidOf(segments.at(-1));
  if (iid !== undefined) {
    const project = segments.slice(0, -1).join("/");
    if (project && !project.includes("/")) return undefined;
    return { kind: "detail", iid, ...(project ? { project } : {}) };
  }
  return segments.length >= 2 ? { kind: "list", project: path } : undefined;
}
