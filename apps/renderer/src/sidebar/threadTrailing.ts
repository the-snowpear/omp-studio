import type { ThreadWaitKind } from "./threadWait";

export type ThreadTrailingHoverMode = "keep" | "reveal";

export type ThreadTrailingState =
  | { readonly kind: "wait"; readonly waitKind: ThreadWaitKind }
  | { readonly kind: "running" }
  | { readonly kind: "completed" }
  | { readonly kind: "new-draft" }
  | { readonly kind: "draft-icon" }
  | { readonly kind: "time"; readonly label: string }
  | { readonly kind: "none" };

export type ThreadTrailingInput = {
  readonly wait?: ThreadWaitKind | undefined;
  readonly running?: boolean | undefined;
  readonly completed?: boolean | undefined;
  readonly unsentNewChat?: boolean | undefined;
  readonly hasDraft?: boolean | undefined;
  readonly timeLabel?: string | undefined;
};

export function resolveThreadTrailingState(input: ThreadTrailingInput): ThreadTrailingState {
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
  return state.kind === "wait" ? "keep" : "reveal";
}
