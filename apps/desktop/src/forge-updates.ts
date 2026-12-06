import type { ConversationRuntimeEvent } from "@omp-studio/studio-protocol";

/** Remote mutations; local checkouts and CI linting do not change collaboration data. */
const FORGE_WRITE_OPERATIONS: Readonly<Record<string, Readonly<Record<string, true>>>> = {
  github: { pr_create: true, pr_update: true, pr_push: true },
  gitlab: { mr_create: true, mr_update: true, mr_push: true, mr_note: true, mr_discussion_resolve: true, job_retry: true },
};

/** Report mutations at completion, including when a later step fails after an earlier write. */
export function observeForgeUpdates(changed: () => void): (event: ConversationRuntimeEvent) => void {
  const updates = new Set<string>();
  return event => {
    if (event.kind === "conversation.tool.started" &&
        event.arguments && typeof event.arguments === "object" && "op" in event.arguments &&
        typeof event.arguments.op === "string" && FORGE_WRITE_OPERATIONS[event.toolName]?.[event.arguments.op] === true) {
      updates.add(event.sessionId + ":" + event.toolCallId);
      if (updates.size > 256) updates.delete(updates.values().next().value!);
    }
    if (event.kind === "conversation.tool.completed" && updates.delete(event.sessionId + ":" + event.toolCallId)) changed();
  };
}
