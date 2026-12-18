import type { StudioSlashCommand } from "./commands";

export type SlashDraft = {
  readonly name: string;
  readonly args: string;
  readonly text: string;
  readonly start: number;
  readonly end: number;
  readonly completing: boolean;
};

export function acceptsParameters(command: StudioSlashCommand): boolean {
  return command.select === "complete-args" || (command.select === "run-now" && command.allowArgs);
}

/** Match a complete catalog name before treating a colon as an argument separator. */
export function parseSlashDraft(text: string, catalog?: readonly StudioSlashCommand[]): SlashDraft | null {
  const match = /^(\s*)\/([^\s]*)/u.exec(text);
  if (!match) return null;
  const token = match[2]!;
  if (/^skill:/u.test(token)) return null;
  const registered = (word: string) => catalog?.some(item => [item.name, ...item.aliases]
    .some(name => name.toLowerCase() === word.toLowerCase()));
  let name = token;
  if (!registered(token)) {
    const colon = token.indexOf(":");
    if (colon > 0 && registered(token.slice(0, colon))) name = token.slice(0, colon);
    else if (token && !/^[\p{L}_][\p{L}\p{N}_-]*(?::[\p{L}\p{N}_-]*)*$/u.test(token)) return null;
  }
  const start = match[1]!.length;
  const end = start + name.length + 1;
  return { name, text, start, end, args: slashArguments(text, end), completing: end === text.length };
}

export function slashArguments(text: string, end: number): string {
  return text.slice(end).replace(/^:/u, "").trim();
}

export function argumentProblem(command: StudioSlashCommand, args: string, zh: boolean): string | undefined {
  const id = "/" + command.name;
  if (args && !command.allowArgs && command.select !== "chip") {
    return zh ? id + " 不接受参数。" : id + " does not accept arguments.";
  }
  if (args.includes("\n") && command.source !== "extension" && command.source !== "prompt-template" &&
      command.source !== "file-command" && !command.side && command.select !== "chip" &&
      !["guided-goal", "compact", "commit", "btw", "queue", "schedule", "tan", "omfg", "handoff"].includes(command.name)) {
    return zh ? id + " 只接受单行参数。" : id + " only accepts a single line.";
  }
  if (!args && acceptsParameters(command) && command.hint?.trim().startsWith("<") && command.hint !== "<arguments>") {
    return zh ? id + " 需要参数 " + command.hint : id + " requires " + command.hint;
  }
  if (command.ui === "request-debug" && args && args !== "request") return zh ? "用法 /debug request" : "Usage /debug request";
  return undefined;
}
