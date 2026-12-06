import type { Document } from "yaml";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Update changed nodes while retaining comments and scalar styles on untouched nodes. */
export function syncYamlDocument(
  document: Document,
  previous: Record<string, unknown>,
  next: Record<string, unknown>,
  path: readonly string[] = [],
): void {
  for (const key of Object.keys(previous)) {
    if (!Object.hasOwn(next, key)) document.deleteIn([...path, key]);
  }
  for (const [key, value] of Object.entries(next)) {
    const old = previous[key];
    const target = [...path, key];
    if (isRecord(old) && isRecord(value)) syncYamlDocument(document, old, value, target);
    else if (JSON.stringify(old) !== JSON.stringify(value)) {
      // Config readers deliberately disable aliases; shared draft objects must
      // be written as independent values rather than anchors and references.
      document.setIn(target, isRecord(value) || Array.isArray(value)
        ? document.createNode(value, { aliasDuplicateObjects: false })
        : value);
    }
  }
}
