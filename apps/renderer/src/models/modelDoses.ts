import type { StudioClient } from "@omp-studio/client-contract";
import type { ModelDoseState } from "@omp-studio/studio-protocol";
import { waitReceipt } from "../hostError";

export async function setModelDoses(client: StudioClient, current: ModelDoseState, recipe: string | null) {
  const { sessionId, selector } = current;
  const handle = await client.command("models.doses.set", { sessionId, selector, recipe });
  return waitReceipt<ModelDoseState>(client, handle.requestId);
}

export function modelDoseStatus({ saved, supportsDoses }: ModelDoseState, zh: boolean): string {
  if (saved?.active) return zh ? `生效中：${saved.recipe}` : `Active: ${saved.recipe}`;
  if (saved) return zh ? `已暂停，切回 ${saved.modelId} 时恢复：${saved.recipe}` : `Paused until you return to ${saved.modelId}: ${saved.recipe}`;
  if (!supportsDoses) return zh ? "当前模型不支持神经元剂量。" : "This model does not support neuron doses.";
  return zh ? "剂量已关闭" : "Doses off";
}
