import type { CommandInput, CommandName, CommandResult, StudioClient } from "@omp-studio/client-contract";
import type { OperatorStateSnapshot } from "@omp-studio/studio-protocol";
import type { ConversationRef, DraftSessionPreset } from "../conversationWorkspace/model";
import { waitReceipt } from "../hostError";

export const DRAFT_PRESET_MEMORY_KEY = "draft-preset";

/** Project only Runtime settings: the draft's worktree choice is consumed by the launch gate. */
export function draftSessionInput(preset: DraftSessionPreset | undefined, ref?: ConversationRef): CommandInput<"session.create"> {
  const modelOptions = {
    ...(preset?.model ? { model: preset.model.selector } : {}),
    ...(preset?.thinking === undefined ? {} : { thinking: preset.thinking }),
  };
  if (ref?.sessionKind === "chat") {
    return { ...modelOptions, sessionKind: "chat", ...(ref.chatSystemPrompt && { chatSystemPrompt: ref.chatSystemPrompt }) };
  }
  return {
    ...modelOptions,
    ...(ref?.noContextFiles && { noContextFiles: true }),
    ...(preset?.approvalMode && { approvalMode: preset.approvalMode }),
  };
}

/** Older Hosts may leave some preferences unapplied when creating a session. */
export async function applyDraftPreset(
  client: StudioClient,
  snapshot: OperatorStateSnapshot,
  preset: DraftSessionPreset | undefined,
  zh: boolean,
  isCurrent: () => boolean,
  retry = false,
): Promise<void> {
  if (!preset || !isCurrent()) return;
  const command = async <T extends CommandName>(name: T, input: CommandInput<T>): Promise<CommandResult<T>> => {
    const handle = await client.command(name, input);
    return waitReceipt<CommandResult<T>>(client, handle.requestId);
  };
  if (preset.model && snapshot.model?.selector !== preset.model.selector) {
    await command("session.model.set", {
      selector: preset.model.selector,
      ...(preset.thinking === undefined ? {} : { thinking: preset.thinking }),
    });
  } else if (preset.thinking !== undefined && (snapshot.model?.configuredThinking ?? snapshot.model?.thinking ?? "off") !== preset.thinking) {
    await command("session.thinking.set", { level: preset.thinking });
  }
  // Partial sync can already have applied the mode to the source session.
  if (snapshot.sessionKind !== "chat" && isCurrent() && preset.approvalMode !== undefined && (retry || snapshot.approvalMode !== preset.approvalMode)) {
    const result = await command("permissions.mode.set", { mode: preset.approvalMode });
    if (result.syncStatus === "partial") {
      throw new Error(zh ? "权限模式仅同步到部分 Runtime，请稍后重试。" : "Permission mode synced to only some Runtimes. Please retry.");
    }
  }
}
