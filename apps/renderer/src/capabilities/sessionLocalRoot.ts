import type { StudioClient } from "@omp-studio/client-contract";
import { waitReceipt } from "../hostError";
import { PREVIEW_LOCAL_ROOT } from "../preview/resourcesPreview";

export async function ensureSessionLocalRoot(client: StudioClient, sessionId: string, preview: boolean) {
  if (preview) return PREVIEW_LOCAL_ROOT;
  const handle = await client.command("resource.local.ensureDir", { sessionId });
  const { result } = await waitReceipt<{ result: { localRootPath: string } }>(client, handle.requestId);
  return result.localRootPath;
}
