import type { OperatorInvokeOutcome, StudioClient } from "@omp-studio/client-contract";
import type { TextToolModelAction, TextToolModelState } from "@omp-studio/studio-protocol";
import { waitReceipt } from "../hostError";

export function textToolsConfirmCopy(action: "on" | "reset", zh: boolean, model?: string) {
  const target = model ?? (zh ? "所有未单独设置的模型" : "all models without an override");
  const question = action === "reset"
    ? zh ? `忘记 ${target} 的选择？继承用户设置后，文本调用可能重新开启。`
      : `Forget the choice for ${target}? Inheriting your user setting may re-enable text calls.`
    : zh ? `在所有会话中长期允许 ${target} 通过文本调用工具？`
      : `Always allow text tool calls for ${target} across all sessions?`;
  const warning = zh ? "文件、网页或图片可能诱导模型写出工具调用。开启后，这些调用会按你的审批模式执行。"
    : "Files, web pages or images can trick a model into writing tool calls. When enabled, these calls run under your approval mode.";
  return { target, question, warning };
}

/** Reset can grant access again when the user-wide setting is on. */
export function confirmTextTools(action: "on" | "reset", zh: boolean, model?: string): boolean {
  const { question, warning } = textToolsConfirmCopy(action, zh, model);
  return window.confirm(`${question}\n\n${warning}`);
}

export async function invokeTextTools(client: StudioClient, args: TextToolModelAction | string): Promise<TextToolModelState> {
  const handle = await client.command("operator.invoke", { commandId: "builtin.text-tools", arguments: args });
  const outcome = await waitReceipt<OperatorInvokeOutcome>(client, handle.requestId);
  return (outcome.result as { textToolModel: TextToolModelState }).textToolModel;
}
