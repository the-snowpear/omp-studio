import { cachedParser } from "./parseCache";

type Group = { path: string; lines: { text: string; offset: number }[] };

/** Parse the native, model-independent display format. Offsets point into the
 * original display so cross-line regex matches can ignore the source gutters. */
export const groupedDisplay = cachedParser("groupedDisplay", (display: string) => {
  const groups: Group[] = [];
  const directories: string[] = [];
  let current: Group | undefined;
  let offset = 0;
  for (const text of display.split("\n")) {
    const header = /^(#+)\s+(.+)$/u.exec(text);
    if (header) {
      const depth = header[1]!.length;
      const name = header[2]!.trimEnd().replace(/\s+\([^)]*\)$/u, "").replace(/#[0-9a-f]+$/iu, "");
      const path = (directories[depth - 2] ?? "") + name;
      directories.length = depth - 1;
      if (name.endsWith("/")) {
        directories.push(path);
        current = undefined;
      } else {
        current = { path, lines: [] };
        groups.push(current);
      }
    } else if (text) {
      if (!current) { current = { path: "", lines: [] }; groups.push(current); }
      current.lines.push({ text, offset });
    }
    offset += text.length + 1;
  }
  return groups;
});
