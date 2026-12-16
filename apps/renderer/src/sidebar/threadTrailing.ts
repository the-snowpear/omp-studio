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
