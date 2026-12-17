import { endsInsideOpenFence, holdPartialTableRow, speculativeStreamingSource } from "@omp-vendor/markdown-stream";
import { mathSpanAt } from "@omp-vendor/math-delimiters";
import { tokenAt } from "./plugins/micromarkOmpTokens";

/** Vendor fence detection splits on LF. Normalize the probe only, leaving the
 * original source and its UTF-16 offsets untouched for selection and review. */
export function hasOpenFence(source: string) {
  return endsInsideOpenFence(source.includes("\r") ? source.replace(/\r\n?/g, "\n") : source);
}

/** Only the uncommitted last line gets synthetic delimiters. */
export function streamHeal(source: string): string {
  if (hasOpenFence(source)) return source;
  const display = speculativeStreamingSource(holdPartialTableRow(source));
  const start = display.lastIndexOf("\n") + 1;
  if (display.length - start > 16 * 1024) return display;
  const opens: string[] = [];
  for (let i = start; i < display.length;) {
    const char = display[i]!;
    if (char === "$" || char === "\\") {
      const token = tokenAt(display, i);
      if (token) { i += token.length; continue; }
      const math = mathSpanAt(display, i);
      if (math) { i = math.end; continue; }
      i += char === "\\" ? 2 : 1;
    } else if (char === "\x60") {
      let end = i + 1;
      while (display[end] === char) end++;
      const marker = display.slice(i, end);
      const close = display.indexOf(marker, end);
      if (close === -1) {
        if (end < display.length) opens.push(marker);
        break;
      }
      i = close + marker.length;
    } else if (char === "*" || (char === "~" && display[i + 1] === "~")) {
      const marker = display[i + 1] === char ? char + char : char;
      if (opens.at(-1) === marker && !/\s/.test(display[i - 1] ?? "")) opens.pop();
      else if (/\S/.test(display[i + marker.length] ?? "")) opens.push(marker);
      i += marker.length;
    } else i++;
  }
  return display + opens.reverse().join("");
}
