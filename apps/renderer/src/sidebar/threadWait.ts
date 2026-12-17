/** Sidebar capsule when a thread is blocked on the operator. */
export type ThreadWaitKind = "approval" | "plan" | "ask";

export const THREAD_WAIT_TONE: Record<ThreadWaitKind, "amber" | "purple" | "blue"> = {
  approval: "amber",
  plan: "purple",
  ask: "blue",
};
