import type { ConversationRuntimeEvent } from "@omp-studio/studio-protocol";

/** Report mutations at completion, including when a later step fails after an earlier write. */
export function observeForgeUpdates(changed: () => void): (event: ConversationRuntimeEvent) => void {
  const updates = new Set<string>();
  return event => {
    if (event.kind === "conversation.tool.started" && event.toolName === "github" &&
        event.arguments && typeof event.arguments === "object" && "op" in event.arguments && event.arguments.op === "pr_update") {
      updates.add(event.sessionId + ":" + event.toolCallId);
      if (updates.size > 256) updates.delete(updates.values().next().value!);
    }
    if (event.kind === "conversation.tool.completed" && updates.delete(event.sessionId + ":" + event.toolCallId)) changed();
  };
}
