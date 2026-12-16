import { registerRendererResource } from "../../rendererResources";

/** Small derived display values only. Large restored fields are owned by their
 * card and charged once to the expanded block cache. */
export function cachedParser<T>(name: string, parse: (text: string) => T) {
  const entries = new Map<string, T>();
  let units = 0;
  const dispose = registerRendererResource("content", () => ({
    [name + "Entries"]: entries.size,
    [name + "InputChars"]: units,
  }));
  import.meta.hot?.dispose(dispose);
  return (text: string): T => {
    if (text.length > 32 * 1024) return parse(text);
    if (entries.has(text)) {
      const prior = entries.get(text)!;
      entries.delete(text);
      entries.set(text, prior);
      return prior;
    }
    const parsed = parse(text);
    entries.set(text, parsed);
    units += text.length;
    while (units > 128 * 1024 || entries.size > 128) {
      const first = entries.keys().next().value!;
      units -= first.length;
      entries.delete(first);
    }
    return parsed;
  };
}
