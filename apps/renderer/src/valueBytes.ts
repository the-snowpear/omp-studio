/** Retained display-data estimate; walks immutable DTOs without serializing their strings. */
export function estimateValueBytes(value: unknown): number {
  if (typeof value === "string") return (value.length + 2) * 2;
  if (value === null || typeof value !== "object") return 8;
  let total = 4;
  if (Array.isArray(value)) {
    for (const entry of value) total += estimateValueBytes(entry) + 2;
  } else {
    for (const key of Object.keys(value)) {
      const entry = (value as Record<string, unknown>)[key];
      if (entry !== undefined) total += (key.length + 3) * 2 + estimateValueBytes(entry);
    }
  }
  return total;
}
