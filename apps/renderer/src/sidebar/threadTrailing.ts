import type { ThreadWaitKind } from "./threadWait";

export function relativeThreadTime(iso: string | number, zh: boolean, now = Date.now()): string {
  const then = typeof iso === "number" ? iso : Date.parse(iso);
  if (!Number.isFinite(then)) return "";
  const seconds = Math.max(0, Math.round((now - then) / 1000));
  if (seconds < 60) return zh ? "刚刚" : "just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h`;
  if (seconds < 86400 * 7) return `${Math.floor(seconds / 86400)}d`;
  return new Date(then).toLocaleDateString(zh ? "zh-CN" : "en-US");
}

export type ThreadTrailingHoverMode = "keep" | "reveal";

export type ThreadTrailingState =
  | { readonly kind: "archiving" }
  | { readonly kind: "wait"; readonly waitKind: ThreadWaitKind }
  | { readonly kind: "running" }
  | { readonly kind: "completed" }
  | { readonly kind: "new-draft" }
  | { readonly kind: "draft-icon" }
  | { readonly kind: "time"; readonly label: string }
  | { readonly kind: "none" };

export type ThreadTrailingInput = {
  readonly archiving?: boolean;
  readonly wait?: ThreadWaitKind | undefined;
  readonly running?: boolean | undefined;
  readonly completed?: boolean | undefined;
  readonly unsentNewChat?: boolean | undefined;
  readonly hasDraft?: boolean | undefined;
  readonly timeLabel?: string | undefined;
};

export function resolveThreadTrailingState(input: ThreadTrailingInput): ThreadTrailingState {
  if (input.archiving) return { kind: "archiving" };
  if (input.wait) return { kind: "wait", waitKind: input.wait };
  if (input.running) return { kind: "running" };
  if (input.completed) return { kind: "completed" };
  if (input.unsentNewChat) return { kind: "new-draft" };
  if (input.hasDraft) return { kind: "draft-icon" };
  if (input.timeLabel) return { kind: "time", label: input.timeLabel };
  return { kind: "none" };
}

/** A blocked thread keeps its status visible as the operator moves into it. */
export function trailingHoverMode(state: ThreadTrailingState): ThreadTrailingHoverMode {
  return state.kind === "archiving" || state.kind === "wait" ? "keep" : "reveal";
}

function estimateTextWidthPx(label: string): number {
  let width = 0;
  for (const ch of label) {
    width += ch.charCodeAt(0) > 127 ? 10.5 : ch === " " || ch === "/" || ch === "." || ch === "-" ? 3.8 : 6.2;
  }
  return Math.ceil(width);
}

/** Width inside `.t-title` occupied by the folded fork count pill on the right edge. */
export function forkBadgeClearPx(forks: number): number {
  if (forks <= 0) return 0;
  return 30 + (String(forks).length - 1) * 7;
}

/** Exact title-mask clearance (at text-font-scale = 1) for a reveal-mode trailing slot. */
export function trailingClearPx(state: ThreadTrailingState, zh: boolean, foldedForks = 0): number {
  const fork = forkBadgeClearPx(foldedForks);
  if (state.kind === "time") {
    if (fork > 0) return fork;
    return state.label ? estimateTextWidthPx(state.label) + 10 : 0;
  }
  if (state.kind === "running" || state.kind === "none") return fork;
  let badge = 0;
  if (state.kind === "completed") badge = zh ? 58 : 82;
  else if (state.kind === "new-draft") badge = zh ? 47 : 54;
  else if (state.kind === "draft-icon") badge = 20;
  return fork > 0 ? fork + badge + 4 : badge;
}
