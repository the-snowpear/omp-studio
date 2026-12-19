import type { SessionKind } from "@omp-studio/studio-protocol";

/** A bare dollar hints at Python, but $HOME and pasted shell prompts remain prose. */
export function inputMode(text: string, sessionKind: SessionKind = "agent") {
  if (text.startsWith("?") && !text.startsWith("??")) return { kind: "btw", prefix: "?", body: text.slice(1).trim() } as const;
  if (sessionKind === "chat") return undefined;
  const match = /^(!{1,2}|\${1,2}(?=\s|$))/u.exec(text);
  if (!match) return undefined;
  const prefix = match[0];
  const body = text.slice(prefix.length).trim();
  if (prefix === "$" && /^(?:\.{0,2}\/|~\/|(?:cd|sudo|git|bun|npm|pnpm|yarn|node|python\d*|cargo|go|make|docker|kubectl)(?:\s|$))/u.test(body)) return undefined;
  return { kind: prefix.startsWith("!") ? "bash" : "python", prefix, body } as const;
}

/** A returned user message must stay prose while its leading text could trigger a composer action. */
export function hasCommandPrefix(text: string): boolean {
  return text.trimStart().startsWith("/") || inputMode(text) !== undefined;
}
